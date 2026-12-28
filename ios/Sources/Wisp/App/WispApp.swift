import SwiftUI

@main
struct WispApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .tint(Theme.accent)
        }
        .onChange(of: phase) { _, now in
            switch now {
            case .background: model.background()
            case .active: model.foreground()
            default: break
            }
        }
    }
}
