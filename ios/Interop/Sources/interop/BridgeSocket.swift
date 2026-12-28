import Foundation
#if canImport(Glibc)
import Glibc
#endif

/// A FrameSocket over TCP to core.ts, which holds the real WebSocket: Linux Foundation has none.
/// Records each way: a type byte, a 4-byte big-endian length, the payload.
final class BridgeSocket: FrameSocket, @unchecked Sendable {
    private let url: URL
    private let port: UInt16
    private var fd: Int32 = -1
    private var queue: DispatchQueue?
    private var events: ((SocketEvent) -> Void)?
    private let lock = NSLock()

    init(url: URL, port: UInt16) {
        self.url = url
        self.port = port
    }

    func start(on queue: DispatchQueue, events: @escaping (SocketEvent) -> Void) {
        self.queue = queue
        self.events = events
        fd = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let ok = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        guard ok == 0 else { return end(nil, failed: true) }
        write("u", Data(url.absoluteString.utf8))
        Thread.detachNewThread { [weak self] in self?.read() }
    }

    func send(_ frame: Data) { write("b", frame) }

    func close() {
        write("x", Data())
        end(nil, failed: false)
    }

    private func write(_ type: Character, _ payload: Data) {
        var out = Data([type.asciiValue!])
        var length = UInt32(payload.count).bigEndian
        out.append(Data(bytes: &length, count: 4))
        out.append(payload)
        lock.lock()
        defer { lock.unlock() }
        guard fd >= 0 else { return }
        _ = out.withUnsafeBytes { Glibc.send(fd, $0.baseAddress, out.count, Int32(MSG_NOSIGNAL)) }
    }

    private func readExactly(_ n: Int) -> Data? {
        var out = Data()
        var chunk = [UInt8](repeating: 0, count: max(n, 1))
        while out.count < n {
            let got = recv(fd, &chunk, n - out.count, 0)
            if got <= 0 { return nil }
            out.append(contentsOf: chunk[0..<got])
        }
        return out
    }

    private func read() {
        while let head = readExactly(5) {
            let length = Int(head[1]) << 24 | Int(head[2]) << 16 | Int(head[3]) << 8 | Int(head[4])
            guard let payload = length == 0 ? Data() : readExactly(length) else { break }
            let said = String(decoding: payload, as: UTF8.self)
            queue?.async {
                switch head[0] {
                case UInt8(ascii: "o"): self.events?(.opened)
                case UInt8(ascii: "b"): self.events?(.frame(payload))
                case UInt8(ascii: "t"): self.events?(.text)
                case UInt8(ascii: "c"): self.end(said.isEmpty ? nil : said, failed: false)
                default: self.end(said.isEmpty ? nil : said, failed: true)
                }
            }
        }
        queue?.async { self.end(nil, failed: true) }
    }

    private func end(_ reason: String?, failed: Bool) {
        guard let events else { return }
        self.events = nil
        events(.closed(reason: reason, failed: failed))
        lock.lock()
        if fd >= 0 { Glibc.close(fd) }
        fd = -1
        lock.unlock()
    }
}
