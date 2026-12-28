import Foundation

/// A core this device paired with: the key it pinned then, and where to reach it.
struct KnownCore: Codable, Equatable, Identifiable, Sendable {
    var name: String
    /// The core's static public key, 64 lowercase hex.
    var key: String
    var addresses: [String]
    var added: Double
    var id: String { key }
}

enum PairResult {
    case paired(coreKey: String, addresses: [String], device: String)
    case refused(String)
}

/// Dials cores, as src/client/channel.ts does: a pinned key for a known core, a ticket or a code to pair.
@MainActor
enum Dialer {
    static let client = "wisp ios"

    static let noCode =
        "That computer let this phone in without showing a code, so there was nothing to check. Nothing was stored."
    static let differed =
        "Nothing was stored. Something answered that wasn't your computer, or the codes differed."
    static let impostor = "What answered isn't the computer with that key, so it was refused. Nothing was stored."
    static let strange = "What answered didn't talk like a wisp core while pairing. Nothing was stored."

    /// Dials a stored core with its key pinned, over whichever of its addresses answers first.
    static func connect(_ core: KnownCore, key: StaticKey) async throws -> Connection {
        guard let pinned = Data(hex: core.key), pinned.count == 32 else {
            throw DialError("the stored key of \(core.name) is not a key")
        }
        let (_, channel) = try await firstOpen(
            core.addresses,
            open: { address in
                guard let url = URL(string: address) else { throw DialError("\(address) is not an address") }
                do {
                    return try await Channel.open(
                        .init(url: url, key: key, coreKey: pinned, client: client, pair: false))
                } catch let error as DialError where error.description.hasPrefix("the core's key is not the one pinned") {
                    throw KeyMismatch(description: mismatch(core, address, error.description))
                }
            },
            close: { $0.close() },
            fatal: { $0 is KeyMismatch })
        return try await Connection.greet(channel)
    }

    static func mismatch(_ core: KnownCore, _ url: String, _ said: String) -> String {
        let got = said.components(separatedBy: ": ").last ?? ""
        return """
            \(core.name) at \(url) answered with a different key than the one this phone pinned when it paired.
            pinned \(core.key)
            answered \(got)
            Either it was reinstalled and made a new key, or someone between here and there is posing as it. \
            If you reinstalled it yourself, forget it here and pair again.
            """
    }

    /// Pairs with a ticket at once, else by a code the owner approves and `confirm` hears yes to.
    static func pair(
        ticket: Ticket?,
        urls given: [String],
        coreKey: Data?,
        name: String,
        key: StaticKey,
        waiting: @escaping (String, Double) -> Void,
        confirm: @escaping (String) async -> Bool
    ) async -> PairResult {
        let urls = ticket?.addresses ?? given
        guard !urls.isEmpty else { return .refused("The ticket names no address.") }
        let won: (url: String, opened: Channel)
        do {
            won = try await firstOpen(
                urls,
                open: { address in
                    guard let url = URL(string: address) else { throw DialError("\(address) is not an address") }
                    let pinned = coreKey ?? keyInPath(address)
                    do {
                        return try await Channel.open(
                            .init(url: url, key: key, coreKey: pinned, ticket: ticket, client: client, name: name))
                    } catch {
                        throw DialError("\(address): \(error)")
                    }
                },
                close: { $0.close() })
        } catch {
            let message = "\(error)"
            return .refused(message.contains("not the one pinned") ? impostor : message)
        }
        let channel = won.opened
        let addresses = [won.url] + urls.filter { $0 != won.url }
        let lines = AsyncStream<JSON> { out in
            channel.deliver(
                lines: { for l in $0 { out.yield(l) } },
                closed: { _ in out.finish() })
        }
        for await m in lines {
            switch m["type"]?.string {
            case "pending":
                waiting(channel.code, m["expiresAt"]?.double ?? 0)
            case "error":
                channel.close()
                return .refused(m["message"]?.string ?? "the core refused")
            case "welcome":
                if ticket == nil {
                    if channel.code.isEmpty {
                        channel.close()
                        return .refused(noCode)
                    }
                    if !(await confirm(channel.code)) {
                        // Asks the core to forget this device, so an approval nobody stood behind isn't left behind.
                        channel.send("{\"type\":\"unpair\",\"id\":1}")
                        try? await Task.sleep(nanoseconds: 1_500_000_000)
                        channel.close()
                        return .refused(differed)
                    }
                }
                channel.close()
                let device = m["device"]?["name"]?.string ?? name
                return .paired(coreKey: channel.coreKey.hex, addresses: addresses, device: device)
            case nil:
                channel.close()
                return .refused(strange)
            default:
                continue
            }
        }
        return .refused("The computer closed the connection while pairing. Nothing was stored.")
    }

    /// A relay address names the core's key: `/c/<64 hex>`.
    static func keyInPath(_ address: String) -> Data? {
        guard let r = address.range(of: #"/c/([0-9a-fA-F]{64})/?$"#, options: .regularExpression) else { return nil }
        let part = address[r].replacingOccurrences(of: "/c/", with: "").replacingOccurrences(of: "/", with: "")
        return Data(hex: part.lowercased())
    }

    /// `host:port` as a direct address, or a 64-hex core key through the default relay.
    static func codeAddress(_ input: String, relay: String = "wss://wisp.wavedash.eu") -> (url: String, key: Data?)? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.count == 64, let key = Data(hex: text.lowercased()) {
            return ("\(relay)/c/\(text.lowercased())", key)
        }
        if text.isEmpty { return nil }
        if text.hasPrefix("ws://") || text.hasPrefix("wss://") { return (text, keyInPath(text)) }
        return ("ws://\(text)/", nil)
    }

    /// A direct address's host says more than a relay's, so it names a core before the key's start does.
    static func coreName(_ addresses: [String], taken: [String]) -> String {
        let direct = addresses.first { keyInPath($0) == nil }
        var host = direct.flatMap { URL(string: $0)?.host } ?? ""
        host = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        let key = addresses.compactMap { keyInPath($0) }.first
        let base = !host.isEmpty ? host : key.map { "computer \($0.hex.prefix(6))" } ?? "computer"
        var name = base
        var n = 2
        while taken.contains(name) {
            name = "\(base) \(n)"
            n += 1
        }
        return name
    }
}

/// Why a dial failed, in words, and how soon to try again. As src/client/failures.ts.
struct Failure {
    enum Retry { case now, backoff, slow, never }
    let text: String
    let retry: Retry

    private static let known: [(String, Failure)] = [
        ("the core is not connected", Failure(text: "Offline, or not connected to its relay", retry: .backoff)),
        ("another connection proved the same key", Failure(text: "The relay took a newer connection", retry: .backoff)),
        ("too many connections", Failure(text: "Too many connections from here, waiting a while", retry: .slow)),
        ("the core did not pick up in time", Failure(text: "No answer through the relay in time", retry: .backoff)),
        ("this relay serves other cores only", Failure(text: "This relay doesn't serve that computer", retry: .never)),
        ("idle too long", Failure(text: "The relay closed an idle connection", retry: .now)),
        ("the core did not answer", Failure(text: "Took the connection but didn't answer", retry: .backoff)),
        ("the core went silent", Failure(text: "Nothing came for over a minute", retry: .now)),
        ("more than the relay can hold", Failure(text: "The relay closed a busy connection", retry: .backoff)),
    ]

    static func of(_ message: String) -> Failure {
        if let k = knownOf(message) { return k }
        if message.contains("connection failed") || message.contains("closed the connection") || message.contains("took too long") {
            return Failure(text: "Can't be reached", retry: .backoff)
        }
        return Failure(text: message, retry: .backoff)
    }

    static func knownOf(_ message: String?) -> Failure? {
        guard let message else { return nil }
        return known.first { message.contains($0.0) }?.1
    }

    func wait(backoff: Double) -> Double {
        switch retry {
        case .now: return 0
        case .slow: return max(30, backoff)
        default: return backoff
        }
    }
}
