import Foundation

struct CoreError: Error, CustomStringConvertible {
    let code: String
    let message: String
    var description: String { message }
}

/// The core does not know this device (a `forbidden` before the welcome). Dialling again will not help.
struct Unpaired: Error, CustomStringConvertible {
    let description: String
}

/// A core answered with another key than the one pinned. Never retried and never bypassed.
struct KeyMismatch: Error, CustomStringConvertible {
    let description: String
}

/// A greeted channel: requests with ids and their replies, and everything else handed to `onPush`.
/// As src/client/lines.ts connectOver.
@MainActor
final class Connection {
    static let welcomeSeconds = 15.0

    let channel: Channel
    private(set) var welcome: JSON = .null
    private var pending: [Int: CheckedContinuation<JSON, Error>] = [:]
    private var nextId = 1
    private var ended = false
    private var greeting: CheckedContinuation<JSON, Error>?
    /// Events, deltas and pushes, in the order the core sent them.
    var onPush: (JSON) -> Void = { _ in }
    var onClosed: (String) -> Void = { _ in }
    private var early: [JSON] = []
    private var listening = false

    private init(_ channel: Channel) {
        self.channel = channel
    }

    /// Waits for the welcome on a channel that already sent its hello.
    static func greet(_ channel: Channel) async throws -> Connection {
        let c = Connection(channel)
        channel.deliver(
            lines: { [weak c] lines in
                for line in lines { c?.receive(line) }
            },
            closed: { [weak c] why in c?.end(why) })
        do {
            c.welcome = try await withCheckedThrowingContinuation { k in
                c.greeting = k
                Task { @MainActor [weak c] in
                    try? await Task.sleep(nanoseconds: UInt64(welcomeSeconds * 1e9))
                    c?.refuse(DialError("the core did not answer: no welcome within \(Int(welcomeSeconds)) s"))
                }
            }
        } catch {
            channel.close()
            throw error
        }
        return c
    }

    /// Pushes that came with the welcome, handed over once the caller listens.
    func listen(_ push: @escaping (JSON) -> Void) {
        onPush = push
        listening = true
        let held = early
        early = []
        for m in held { push(m) }
    }

    var closed: Bool { ended }

    @discardableResult
    func request(_ body: [String: JSON]) async throws -> JSON {
        if ended { throw CoreError(code: "internal", message: "the connection to the core closed") }
        let id = nextId
        nextId += 1
        var b = body
        b["id"] = JSON(id)
        let line = JSON.object(b).encoded
        guard line.utf8.count <= Protocol.maxLine else {
            throw CoreError(code: "too_large", message: "a message may be at most 4 MB")
        }
        return try await withCheckedThrowingContinuation { k in
            pending[id] = k
            channel.send(line)
        }
    }

    func close() {
        channel.close()
    }

    private func refuse(_ error: Error) {
        greeting?.resume(throwing: error)
        greeting = nil
    }

    private func receive(_ m: JSON) {
        guard let type = m["type"]?.string else { return }
        switch type {
        case "welcome":
            greeting?.resume(returning: m)
            greeting = nil
        case "reply":
            guard let id = m["id"]?.int, let k = pending.removeValue(forKey: id) else { return }
            k.resume(returning: m["result"] ?? .null)
        case "error" where m["id"]?.int != nil:
            guard let k = pending.removeValue(forKey: m["id"]!.int!) else { return }
            k.resume(throwing: CoreError(code: m["code"]?.string ?? "internal", message: m["message"]?.string ?? ""))
        case "error" where greeting != nil:
            let message = m["message"]?.string ?? "the core refused"
            refuse(m["code"]?.string == "forbidden" ? Unpaired(description: message) : CoreError(code: m["code"]?.string ?? "internal", message: message))
        case "pending" where greeting != nil:
            refuse(Unpaired(description: "the core does not know this device: it waits to be approved"))
        default:
            if listening {
                onPush(m)
            } else {
                early.append(m)
            }
        }
    }

    private func end(_ why: String) {
        if ended { return }
        ended = true
        let error = CoreError(code: "internal", message: "the connection to the core closed")
        refuse(DialError(why))
        for k in pending.values { k.resume(throwing: error) }
        pending = [:]
        onClosed(why)
    }
}
