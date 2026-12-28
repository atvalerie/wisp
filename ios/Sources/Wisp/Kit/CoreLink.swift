import Foundation
import Observation

/// One paired core kept connected: it dials again after a drop, holds the listing and the
/// sessions open on this phone, and attaches the open one from the last event it has.
/// As src/web/link.ts coreLink.
@MainActor
@Observable
final class CoreLink {
    enum State: Equatable {
        case connecting
        case connected
        case lost(reason: String, retryAt: Date)
        /// Not without the person doing something: a key mismatch, or a relay that refuses.
        case refused(String)
        case removed(retryAt: Date)
    }

    static let delays: [Double] = [1, 2, 4, 8, 15]
    static let removedSeconds = 60.0

    let core: KnownCore
    private(set) var state: State = .connecting
    private(set) var sessions: [SessionInfo] = []
    private(set) var profiles: [Profile] = []
    /// By profile, as the core last reported them.
    private(set) var limits: [String: [LimitWindow]] = [:]
    private(set) var home = ""
    private(set) var startCwd = ""
    private(set) var folders: [String] = []
    /// A refusal or an error to show once.
    var notice: String?
    private(set) var views: [String: SessionView] = [:]
    /// The session on screen, attached while connected and in sight.
    private(set) var open: String?

    @ObservationIgnored private let key: StaticKey
    @ObservationIgnored private let cache: EventCache
    @ObservationIgnored private var conn: Connection?
    @ObservationIgnored private var stopped = false
    @ObservationIgnored private var wakeUp: (() -> Void)?
    @ObservationIgnored private var hidden = false
    @ObservationIgnored private var dial: (KnownCore, StaticKey) async throws -> Connection
    /// Sessions shown lately, the newest last. Only the last few stay folded in memory.
    @ObservationIgnored private var recent: [String] = []
    /// A session that needs the person or finished, while it is not on screen.
    @ObservationIgnored var onNews: ((SessionInfo, String) -> Void)?
    static let kept = 8

    init(core: KnownCore, key: StaticKey, cache: EventCache,
         dial: @escaping (KnownCore, StaticKey) async throws -> Connection = { try await Dialer.connect($0, key: $1) }) {
        self.core = core
        self.key = key
        self.cache = cache
        self.dial = dial
        Task { await run() }
    }

    var connected: Bool { conn != nil }

    func stop() {
        stopped = true
        for v in views.values { v.flush() }
        conn?.close()
        conn = nil
        wakeUp?()
    }

    // MARK: sessions

    func view(_ id: String) -> SessionView {
        if let v = views[id] { return v }
        let v = SessionView(id: id, core: core.key, cache: cache)
        views[id] = v
        return v
    }

    /// Shows a session: what is stored folds at once, then the core sends what came after.
    func show(_ id: String?) async {
        let before = open
        open = id
        if let before, before != id, let c = conn {
            views[before]?.flush()
            Task { _ = try? await c.request(["type": "detach", "session": JSON(before)]) }
        }
        guard let id else { return }
        let v = view(id)
        recent.removeAll { $0 == id }
        recent.append(id)
        while recent.count > Self.kept {
            let old = recent.removeFirst()
            views[old]?.flush()
            views.removeValue(forKey: old)
        }
        await v.load()
        if open == id, let c = conn, !hidden { await attach(c, v) }
    }

    private func attach(_ c: Connection, _ v: SessionView) async {
        v.catchingUp = true
        v.replaying = v.from == 0
        defer {
            v.catchingUp = false
            v.replaying = false
        }
        // Nothing stored: older turns come as an outline, so a long session opens at once.
        var body: [String: JSON] = ["type": "attach", "session": JSON(v.id), "from": JSON(v.from)]
        if v.from == 0 && !v.whole { body["outline"] = ["budget": JSON(Self.openBytes)] }
        do {
            try await c.request(body)
        } catch let e as CoreError where e.code == "bad_request" && e.message.hasPrefix("from must be") {
            v.reset()
            _ = try? await c.request(["type": "attach", "session": JSON(v.id), "from": 0])
        } catch let e as CoreError where e.code == "cancelled" {
        } catch {
            if c === conn { notice = "Couldn't open the session: \(error)" }
        }
        v.flush()
    }

    /// Bytes of whole turns a session asks for when nothing of it is stored, as src/client/earlier.ts.
    static let openBytes = 512 * 1024

    /// The open session's outlined turns: the whole session replayed once, and kept from then on.
    func earlier() async {
        guard let id = open, let v = views[id], let c = conn, v.transcript.outlined > 0, !v.replaying else { return }
        v.reveal = v.transcript.outlineBefore
        v.reset()
        v.whole = true
        await attach(c, v)
    }

    // MARK: requests

    /// A request to the core. A refusal becomes the notice and nil.
    @discardableResult
    func request(_ body: [String: JSON]) async -> JSON? {
        guard let c = conn else {
            notice = "Not connected"
            return nil
        }
        do {
            return try await c.request(body)
        } catch {
            notice = "\(error)"
            return nil
        }
    }

    /// A request that throws, for callers that say a refusal their own way.
    func ask(_ body: [String: JSON]) async throws -> JSON {
        guard let c = conn else { throw CoreError(code: "internal", message: "Not connected") }
        return try await c.request(body)
    }

    // MARK: app life

    /// Out of sight: iOS freezes the app without closing its socket, so the open session is let go.
    func hide() {
        hidden = true
        for v in views.values { v.flush() }
        if let id = open, let c = conn {
            Task { try? await c.request(["type": "detach", "session": JSON(id)]) }
        }
    }

    /// Back in sight: retry at once, or check the channel still answers, then attach again.
    func wake() async {
        hidden = false
        if let wakeUp { return wakeUp() }
        guard let c = conn else { return }
        let alive = await withTaskGroup(of: Bool.self) { group in
            group.addTask { @MainActor in (try? await c.request(["type": "core_info"])) != nil }
            group.addTask {
                try? await Task.sleep(nanoseconds: 4_000_000_000)
                return false
            }
            let first = await group.next() ?? false
            group.cancelAll()
            return first
        }
        if !alive {
            if c === conn { c.close() }
            return
        }
        if let id = open { await attach(c, view(id)) }
    }

    // MARK: the loop

    private func run() async {
        var attempt = 0
        while !stopped {
            state = .connecting
            do {
                let c = try await dial(core, key)
                if stopped { return c.close() }
                attempt = 0
                let why = await connected(c)
                if stopped { return }
                conn = nil
                let dropped = Failure.knownOf(why)
                let wait = dropped?.wait(backoff: Self.delays[0]) ?? Self.delays[0]
                state = .lost(reason: dropped?.text ?? "The connection dropped", retryAt: Date().addingTimeInterval(wait))
                await pause(wait)
            } catch {
                if stopped { return }
                if error is Unpaired {
                    state = .removed(retryAt: Date().addingTimeInterval(Self.removedSeconds))
                    await pause(Self.removedSeconds)
                    continue
                }
                if let e = error as? KeyMismatch {
                    state = .refused(e.description)
                    return
                }
                let failed = Failure.of("\(error)")
                if failed.retry == .never {
                    state = .refused(failed.text)
                    return
                }
                let wait = failed.wait(backoff: Self.delays[min(attempt, Self.delays.count - 1)])
                attempt += 1
                state = .lost(reason: failed.text, retryAt: Date().addingTimeInterval(wait))
                await pause(wait)
            }
        }
    }

    /// Runs one connection until it closes, and gives the reason.
    private func connected(_ c: Connection) async -> String {
        conn = c
        let w = c.welcome
        profiles = Profile.list(w["profiles"])
        home = w["home"]?.string ?? ""
        startCwd = w["cwd"]?.string ?? ""
        let why = await withCheckedContinuation { (k: CheckedContinuation<String, Never>) in
            c.onClosed = { k.resume(returning: $0) }
            c.listen { [weak self] m in self?.push(m) }
            state = .connected
            Task {
                if let info = try? await c.request(["type": "core_info"]) { self.info(info) }
            }
            Task {
                if let r = try? await c.request(["type": "list_sessions"]) {
                    self.sessions = (r["sessions"]?.array ?? []).compactMap { SessionInfo($0) }
                }
                if let id = self.open, !self.hidden {
                    let v = self.view(id)
                    await v.load()
                    await self.attach(c, v)
                }
            }
        }
        for v in views.values { v.flush() }
        return why
    }

    private func info(_ j: JSON) {
        for l in j["limits"]?.array ?? [] {
            if let p = l["profile"]?.string { limits[p] = LimitWindow.list(l["windows"]) }
        }
        if let p = j["profiles"], !Profile.list(p).isEmpty { profiles = Profile.list(p) }
    }

    private func push(_ m: JSON) {
        switch m["type"]?.string {
        case "event", "delta", "outline", "subagent_progress", "subagent_context":
            if let s = m["session"]?.string { views[s]?.apply(m) }
        case "session":
            guard let s = SessionInfo(m["session"]) else { return }
            if let at = sessions.firstIndex(where: { $0.id == s.id }) {
                if hidden || open != s.id, let news = s.news(since: sessions[at]) { onNews?(s, news) }
                sessions[at] = s
            } else {
                sessions.append(s)
            }
        case "session_deleted":
            sessions.removeAll { $0.id == m["session"]?.string }
        case "profiles":
            profiles = Profile.list(m["profiles"])
        case "core_info":
            info(m)
        case "limits":
            if let p = m["profile"]?.string { limits[p] = LimitWindow.list(m["windows"]) }
        case "my_folders":
            folders = (m["folders"]?.array ?? []).compactMap(\.string)
        case "error":
            notice = m["message"]?.string
        default:
            break
        }
    }

    private func pause(_ seconds: Double) async {
        await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in
            var done = false
            let finish = {
                if done { return }
                done = true
                k.resume()
            }
            wakeUp = finish
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(seconds * 1e9))
                finish()
            }
        }
        wakeUp = nil
    }
}
