import Foundation
import UIKit
import UserNotifications

/// Local notifications from the listing the core keeps sending while the app still runs.
/// No Apple push: once iOS suspends the app, nothing arrives until it is opened again.
@MainActor
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notifier()

    /// Opens a session from a tapped notification.
    var open: ((_ core: String, _ session: String) -> Void)?
    private var task: UIBackgroundTaskIdentifier = .invalid

    func start() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    /// Asks iOS for the time it gives a backgrounded app, so a turn ending soon after still notifies.
    func background() {
        guard task == .invalid else { return }
        task = UIApplication.shared.beginBackgroundTask(withName: "listen") { [weak self] in self?.end() }
    }

    func foreground() {
        end()
    }

    private func end() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }

    func post(core: KnownCore, session: SessionInfo, news: String) {
        let c = UNMutableNotificationContent()
        c.title = "wisp on \(core.name)"
        let name = session.title.isEmpty ? Names.folder(session.cwd) : session.title
        c.body = "\(name) \(news)"
        c.sound = .default
        c.threadIdentifier = session.id
        c.userInfo = ["core": core.key, "session": session.id]
        let id = "wisp-\(core.key.prefix(8))-\(session.id)"
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: c, trigger: nil))
    }

    /// Clears what was shown for a session once it is on screen.
    func seen(core: String, session: String) {
        let id = "wisp-\(core.prefix(8))-\(session)"
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        guard let core = info["core"] as? String, let session = info["session"] as? String else { return }
        await MainActor.run { self.open?(core, session) }
    }
}
