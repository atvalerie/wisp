import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct DialError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

/// One encrypted channel to a core over a WebSocket, as src/wire/dial.ts runs it: the XX
/// handshake, the hello, whole JSON lines each way, and a ping every 30 seconds.
///
/// Everything mutable lives on `queue`, where the socket's events arrive. Lines reach the caller on
/// the main queue, parsed, a frame's worth at a time.
final class Channel: @unchecked Sendable {
    struct Options {
        var url: URL
        var key: StaticKey
        /// The core's key pinned at pairing, or the ticket's. A core with another key is refused.
        var coreKey: Data?
        var ticket: Ticket?
        var client: String
        /// This device's name, sent when pairing.
        var name: String = ""
        /// False to connect as a known device only: an unknown key is refused at once.
        var pair: Bool = true
        var handshakeSeconds: Double = 10
        var keepaliveSeconds: Double = 30
        var silenceSeconds: Double = 75
    }

    /// Makes the socket for an address. The interop check replaces it.
    nonisolated(unsafe) static var makeSocket: (URL, Double) -> FrameSocket = { URLSessionSocket(url: $0, timeout: $1) }

    let options: Options
    private let queue = DispatchQueue(label: "wisp.channel")
    private var socket: FrameSocket
    private let handshake: Handshake
    private var sender: CipherState?
    private var receiver: CipherState?
    private var input = Data()
    private let nonce: Data
    private var opening: CheckedContinuation<Void, Error>?
    private var opened = false
    private var dead = false
    private var finished = false
    private var welcomed = false
    private var matched = false
    private var reason = "closed"
    private var heard = Date()
    private var timers: [DispatchSourceTimer] = []
    private var buffered: [JSON] = []
    private var onLines: (([JSON]) -> Void)?
    private var onClosed: ((String) -> Void)?

    /// The core's static key, once the handshake carried it.
    private(set) var coreKey = Data()
    /// The code worked out on this device for code pairing, set before `pending` is passed on.
    private(set) var code = ""

    private init(_ options: Options) {
        self.options = options
        handshake = Handshake(staticKey: options.key)
        var n = Data(count: Pairing.nonceBytes)
        for i in 0..<n.count { n[i] = UInt8.random(in: 0...255) }
        nonce = n
        socket = Self.makeSocket(options.url, options.handshakeSeconds)
    }

    /// Runs the handshake, checks the core's key, then sends the hello. The caller reads `welcome` or `pending`.
    static func open(_ options: Options) async throws -> Channel {
        let channel = Channel(options)
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                channel.queue.async { channel.start(c) }
            }
        } onCancel: {
            channel.close()
        }
        return channel
    }

    /// Hands over the lines, and the reason once it closes. Lines that came before wait for this.
    func deliver(lines: @escaping ([JSON]) -> Void, closed: @escaping (String) -> Void) {
        queue.async {
            self.onLines = lines
            self.onClosed = closed
            let early = self.buffered
            self.buffered = []
            if !early.isEmpty { DispatchQueue.main.async { lines(early) } }
            if self.finished {
                let why = self.reason
                DispatchQueue.main.async { closed(why) }
            }
        }
    }

    func send(_ line: String) {
        queue.async { self.sendLine(line) }
    }

    func close() {
        queue.async {
            guard !self.dead else { return }
            self.dead = true
            self.socket.close()
            self.finish()
        }
    }

    // MARK: on the queue

    private func start(_ c: CheckedContinuation<Void, Error>) {
        opening = c
        socket.start(on: queue) { [weak self] event in self?.on(event) }
        after(options.handshakeSeconds) { [weak self] in
            guard let self, !self.opened else { return }
            self.fail("the handshake took too long")
        }
    }

    private func on(_ event: SocketEvent) {
        switch event {
        case .opened:
            do {
                socket.send(try handshake.write())
            } catch {
                fail("\(error)")
            }
        case .frame(let frame):
            handle(frame)
        case .text:
            fail("the core sent text where it must send binary")
        case .closed(let said, let failed):
            if reason == "closed" {
                if let said {
                    reason = said
                } else if !dead {
                    reason = failed || !opened ? "the connection failed" : "the core closed the connection"
                }
            }
            if !opened { fail(reason) }
            finish()
        }
    }

    private func handle(_ frame: Data) {
        guard !dead else { return }
        do {
            if !opened { return try shake(frame) }
            guard frame.count <= Noise.maxMessage else { return fail("a frame over 65535 bytes") }
            heard = Date()
            input += try receiver!.decrypt(ad: Data(), frame)
            var out: [JSON] = []
            while !dead, let nl = input.firstIndex(of: 10) {
                let line = input[input.startIndex..<nl]
                input = Data(input[(nl + 1)...])
                guard let json = JSON.parse(Data(line)) else {
                    out.append(.null)
                    continue
                }
                if json["type"]?.string == "pong" { continue }
                if welcomed || pairing(json) { out.append(json) }
            }
            pass(out)
        } catch {
            fail("\(error)")
        }
    }

    private func shake(_ frame: Data) throws {
        guard try handshake.read(frame).isEmpty else { return fail("the core sent a handshake payload") }
        let theirs = handshake.remoteStatic!
        let pinned = options.ticket?.coreKey ?? options.coreKey
        if let pinned, !equalBytes(pinned, theirs) { return fail("the core's key is not the one pinned: \(theirs.hex)") }
        socket.send(try handshake.write())
        let pair = try handshake.split()
        sender = pair.send
        receiver = pair.receive
        coreKey = theirs
        opened = true
        var hello: [String: JSON] = ["type": "hello", "protocol": JSON(Protocol.version), "client": JSON(options.client)]
        if options.pair {
            var p: [String: JSON] = ["name": JSON(options.name)]
            if let t = options.ticket {
                p["ticket"] = ["id": JSON(t.id.hex), "secret": JSON(t.secret.hex)]
            } else {
                p["commit"] = JSON(Pairing.commit(nonce).hex)
            }
            hello["pair"] = .object(p)
        }
        sendLine(JSON.object(hello).encoded)
        heard = Date()
        every(options.keepaliveSeconds) { [weak self] in
            guard let self, !self.dead else { return }
            if Date().timeIntervalSince(self.heard) <= self.options.silenceSeconds {
                self.sendLine("{\"type\":\"ping\"}")
            } else {
                self.fail("the core went silent")
                self.finish()
            }
        }
        opening?.resume()
        opening = nil
    }

    /// Code pairing before the welcome. False for a line not to pass on.
    private func pairing(_ m: JSON) -> Bool {
        let type = m["type"]?.string
        let pinned = options.ticket?.coreKey ?? options.coreKey
        if type == "welcome" {
            if pinned == nil && !matched {
                fail("the core welcomed this device without pairing it")
                return false
            }
            welcomed = true
        }
        if type == "pair_nonce" {
            guard code.isEmpty, let theirs = m["nonce"]?.string.flatMap({ Data(hex: $0) }), theirs.count == Pairing.nonceBytes
            else {
                fail("the core sent a bad pairing nonce")
                return false
            }
            code = Pairing.code(hash: handshake.hash, deviceNonce: nonce, coreNonce: theirs)
            sendLine(JSON.object(["type": "pair_reveal", "nonce": JSON(nonce.hex)]).encoded)
            return false
        }
        if type == "pending" {
            guard !code.isEmpty, m["code"]?.string == code else {
                fail("the core shows another code than this device worked out")
                return false
            }
            matched = true
        }
        return true
    }

    private func pass(_ lines: [JSON]) {
        guard !lines.isEmpty else { return }
        if let onLines {
            DispatchQueue.main.async { onLines(lines) }
        } else {
            buffered += lines
        }
    }

    private func sendLine(_ line: String) {
        guard opened, !dead, let sender else { return }
        let bytes = Data((line.hasSuffix("\n") ? line : line + "\n").utf8)
        var at = 0
        do {
            while at < bytes.count {
                let end = min(at + Noise.maxPayload, bytes.count)
                socket.send(try sender.encrypt(ad: Data(), bytes.subdata(in: at..<end)))
                at = end
            }
        } catch {
            fail("\(error)")
        }
    }

    private func fail(_ why: String) {
        guard !dead else { return }
        dead = true
        reason = why
        if !opened, let opening {
            self.opening = nil
            opening.resume(throwing: DialError(why))
        }
        socket.close()
        if opened { finish() }
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        dead = true
        for t in timers { t.cancel() }
        timers = []
        if let opening {
            self.opening = nil
            opening.resume(throwing: DialError(reason))
        }
        let why = reason
        if let onClosed { DispatchQueue.main.async { onClosed(why) } }
    }

    private func after(_ seconds: Double, _ run: @escaping () -> Void) {
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + seconds)
        t.setEventHandler(handler: run)
        t.resume()
        timers.append(t)
    }

    private func every(_ seconds: Double, _ run: @escaping () -> Void) {
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + seconds, repeating: seconds)
        t.setEventHandler(handler: run)
        t.resume()
        timers.append(t)
    }
}

enum Protocol {
    /// src/protocol.ts PROTOCOL.
    static let version = 1
    /// The largest line either side accepts.
    static let maxLine = 4 * 1024 * 1024
    static let maxImageBytes = 2_621_440
    static let answerChoice = "answer"
    static let dismissChoice = "dismiss"
}
