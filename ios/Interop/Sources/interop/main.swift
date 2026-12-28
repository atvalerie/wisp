// Runs the app's wire and session code against a core: `swift run interop '<core.ts line>'`.
// Pairs by ticket and by code, prompts the fake agent, answers a permission, then reopens the
// session from the event cache. Exits 1 on the first check that fails.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

func check(_ ok: Bool, _ what: String) {
    print(ok ? "ok    \(what)" : "FAIL  \(what)")
    if !ok { exit(1) }
}

@MainActor
func until(_ what: String, seconds: Double = 5, _ done: () -> Bool) async {
    let end = Date().addingTimeInterval(seconds)
    while !done() {
        if Date() > end { check(false, what) }
        try? await Task.sleep(nanoseconds: 20_000_000)
    }
    check(true, what)
}

@MainActor
func main() async {
    guard CommandLine.arguments.count > 1, let given = JSON.parse(CommandLine.arguments[1]),
        let ticketText = given["ticket"]?.string, let address = given["address"]?.string
    else {
        print("usage: interop '{\"ticket\":...,\"address\":...}'")
        exit(2)
    }
    if let port = given["bridge"]?.int {
        Channel.makeSocket = { url, _ in BridgeSocket(url: url, port: UInt16(port)) }
    }
    check(vectors(), "Noise XX passes the cacophony and snow vectors")
    check(Ticket(ticketText) != nil, "the ticket decodes")
    let ticket = Ticket(ticketText)!
    let key = StaticKey()

    let paired = await Dialer.pair(
        ticket: ticket, urls: [], coreKey: nil, name: "interop phone", key: key, waiting: { _, _ in }, confirm: { _ in false })
    guard case .paired(let coreKey, let addresses, let device) = paired else {
        return check(false, "pairs by ticket: \(paired)")
    }
    check(coreKey == ticket.coreKey.hex, "pairs by ticket as \(device)")

    let core = KnownCore(name: "fake", key: coreKey, addresses: addresses, added: 0)
    let cacheDir = FileManager.default.temporaryDirectory.appendingPathComponent("wisp-interop-\(UUID().uuidString)")
    let cache = EventCache(root: cacheDir)
    let link = CoreLink(core: core, key: key, cache: cache)
    await until("connects with the pinned key") { link.connected }

    guard let made = await link.request(["type": "create_session", "cwd": JSON(given["cwd"]?.string ?? "/tmp")]),
        let session = made["session"]?["id"]?.string
    else { return check(false, "creates a session: \(link.notice ?? "")") }
    check(true, "creates a session")
    await link.show(session)
    let view = link.view(session)
    await until("the session is attached") { view.transcript.agents["a1"] != nil }

    _ = await link.request(["type": "prompt", "session": JSON(session), "text": "hello"])
    await until("a streamed turn folds into one message") {
        view.transcript.turns.first?.ended != nil
    }
    let items = view.transcript.turns.first?.items ?? []
    guard case .text(let block)? = items.first else { return check(false, "the turn holds a message") }
    check(items.count == 1 && block.text == "Hello" && block.done, "the message reads Hello")

    _ = await link.request(["type": "prompt", "session": JSON(session), "text": "write"])
    await until("a permission question waits") { view.transcript.waiting != nil }
    let q = view.transcript.waiting!
    check(q.choices.map(\.id).contains("allow"), "the question offers allow")
    _ = await link.request(["type": "answer", "session": JSON(session), "ask": JSON(q.ask), "choice": "allow"])
    await until("the answered turn ends") { view.transcript.turns.count == 2 && view.transcript.turns[1].ended != nil }
    let seen = view.transcript.lastSeq
    link.stop()
    try? await Task.sleep(nanoseconds: 600_000_000)

    let again = CoreLink(core: core, key: key, cache: cache)
    let reopened = again.view(session)
    await reopened.load()
    check(reopened.transcript.lastSeq == seen && reopened.transcript.turns.count == 2, "the cache folds \(seen + 1) events")
    await until("connects again") { again.connected }
    await again.show(session)
    _ = await again.request(["type": "prompt", "session": JSON(session), "text": "hello"])
    await until("the reattached session goes on with no gap or repeat") {
        reopened.transcript.turns.count == 3 && reopened.transcript.turns[2].ended != nil
    }
    again.stop()

    var shown = ""
    let byCode = await Dialer.pair(
        ticket: nil, urls: [address], coreKey: nil, name: "code phone", key: StaticKey(),
        waiting: { code, _ in shown = code }, confirm: { code in code == shown })
    if case .paired = byCode {
        check(true, "pairs by code \(Pairing.grouped(shown))")
    } else {
        check(false, "pairs by code: \(byCode)")
    }
    try? FileManager.default.removeItem(at: cacheDir)
    print("all checks passed")
}

/// The published vectors for Noise_XX_25519_ChaChaPoly_SHA256 the core's tests use, initiator side.
func vectors() -> Bool {
    let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../")
    let file = repo.appendingPathComponent("test/fixtures/noise-xx-25519-chachapoly-sha256.json").standardized
    guard let data = try? Data(contentsOf: file), let all = JSON.parse(data)?["vectors"]?.array else { return false }
    return all.allSatisfy(vector)
}

func vector(_ v: JSON) -> Bool {
    func hex(_ s: String?) -> Data { Data(hex: s ?? "") ?? Data() }
    do {
        let hs = Handshake(
            staticKey: try StaticKey(rawRepresentation: hex(v["init_static"]?.string)), prologue: hex(v["init_prologue"]?.string),
            ephemeral: try StaticKey(rawRepresentation: hex(v["init_ephemeral"]?.string)))
        let messages = v["messages"]?.array ?? []
        guard try hs.write(hex(messages[0]["payload"]?.string)).hex == messages[0]["ciphertext"]?.string,
            try hs.read(hex(messages[1]["ciphertext"]?.string)).hex == messages[1]["payload"]?.string,
            try hs.write(hex(messages[2]["payload"]?.string)).hex == messages[2]["ciphertext"]?.string
        else { return false }
        if let h = v["handshake_hash"]?.string, hs.hash.hex != h { return false }
        let pair = try hs.split()
        for (i, m) in messages.enumerated().dropFirst(3) {
            // Senders keep alternating after the handshake: odd messages are the responder's.
            if i % 2 == 0 {
                guard try pair.send.encrypt(ad: Data(), hex(m["payload"]?.string)).hex == m["ciphertext"]?.string else { return false }
            } else {
                guard try pair.receive.decrypt(ad: Data(), hex(m["ciphertext"]?.string)).hex == m["payload"]?.string else { return false }
            }
        }
        return true
    } catch {
        print("      \(error)")
        return false
    }
}

await main()
