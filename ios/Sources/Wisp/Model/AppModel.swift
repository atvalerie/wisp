import Foundation
import Observation
import UIKit

/// What the app holds: the paired cores, the one shown, its link, and the session on screen.
/// The last core and session are remembered, so a launch opens straight onto them from the cache.
@MainActor
@Observable
final class AppModel {
    private(set) var cores: [KnownCore] = []
    private(set) var link: CoreLink?
    var drawerOpen = false
    /// When a sideways swipe last moved the drawer. A tap that ends one isn't a tap.
    @ObservationIgnored var swiped = Date.distantPast

    /// A tap now, not the lift of a swipe over a button.
    var tapping: Bool { Date().timeIntervalSince(swiped) > 0.3 }
    var deviceName: String {
        didSet { UserDefaults.standard.set(deviceName, forKey: "deviceName") }
    }

    @ObservationIgnored let key = DeviceKey.load()
    @ObservationIgnored let cache = EventCache.standard
    @ObservationIgnored private let file: URL

    init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        file = support.appendingPathComponent("cores.json")
        deviceName = UserDefaults.standard.string(forKey: "deviceName") ?? UIDevice.current.name
        if let data = try? Data(contentsOf: file), let stored = try? JSONDecoder().decode([KnownCore].self, from: data) {
            cores = stored
        }
        let last = UserDefaults.standard.string(forKey: "core")
        if let core = cores.first(where: { $0.key == last }) ?? cores.first { select(core) }
        Notifier.shared.open = { [weak self] core, session in self?.reach(core, session) }
        Notifier.shared.start()
    }

    /// Shows a session a notification named, on its own core.
    func reach(_ core: String, _ session: String) {
        guard let known = cores.first(where: { $0.key == core }) else { return }
        select(known)
        open(session)
    }

    var core: KnownCore? { link?.core }

    /// The session on screen, if any.
    var session: String? { link?.open }

    func select(_ core: KnownCore) {
        if link?.core.key == core.key { return }
        link?.stop()
        let made = CoreLink(core: core, key: key, cache: cache)
        made.onNews = { s, news in Notifier.shared.post(core: core, session: s, news: news) }
        link = made
        UserDefaults.standard.set(core.key, forKey: "core")
        let last = UserDefaults.standard.string(forKey: "session.\(core.key)")
        Task { await made.show(last) }
    }

    func open(_ session: String?) {
        guard let link else { return }
        if let session { Notifier.shared.seen(core: link.core.key, session: session) }
        UserDefaults.standard.set(session, forKey: "session.\(link.core.key)")
        Task { await link.show(session) }
    }

    /// Starts a session in `cwd` and opens it. `like` lends it the model and mode of the one shown.
    func newSession(cwd: String, worker: String?) async {
        guard let link else { return }
        var body: [String: JSON] = ["type": "create_session", "cwd": JSON(cwd)]
        if let worker { body["worker"] = JSON(worker) }
        if let like = link.open { body["like"] = JSON(like) }
        guard let made = await link.request(body), let id = made["session"]?["id"]?.string else { return }
        open(id)
    }

    func keep(_ core: KnownCore) {
        cores.removeAll { $0.key == core.key || $0.name == core.name }
        cores.append(core)
        save()
        link?.stop()
        link = nil
        select(core)
    }

    func rename(_ core: KnownCore, to name: String) {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, let at = cores.firstIndex(where: { $0.key == core.key }) else { return }
        cores[at].name = clean
        save()
    }

    /// Asks the core to forget this phone, then forgets it here whether or not it answered.
    func forget(_ core: KnownCore) async {
        if link?.core.key == core.key {
            _ = try? await link?.ask(["type": "unpair"])
            link?.stop()
            link = nil
        }
        cache.dropCore(core.key)
        cores.removeAll { $0.key == core.key }
        UserDefaults.standard.removeObject(forKey: "session.\(core.key)")
        save()
        if let next = cores.first { select(next) }
    }

    func background() {
        link?.hide()
        Notifier.shared.background()
    }

    func foreground() {
        Notifier.shared.foreground()
        if let link, let id = link.open { Notifier.shared.seen(core: link.core.key, session: id) }
        Task { await link?.wake() }
    }

    private func save() {
        guard let data = try? JSONEncoder().encode(cores) else { return }
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
