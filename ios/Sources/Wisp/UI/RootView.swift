import SwiftUI

/// Pairing until there is a computer, then the chat with the session drawer behind it. The chat
/// slides right to show the drawer, as in the ChatGPT app: a swipe right anywhere or the menu
/// button opens it, a tap on the chat or a swipe back closes it.
struct RootView: View {
    @Bindable var model: AppModel
    @State private var drag: CGFloat = 0
    /// Which way the finger first went: sideways moves the drawer and holds the lists still, up or
    /// down leaves the drag to them. Nil between drags.
    @State private var sideways: Bool?

    var body: some View {
        if let link = model.link {
            GeometryReader { geo in
                let width = min(geo.size.width * 0.84, 360)
                let shift = min(width, max(0, (model.drawerOpen ? width : 0) + drag))
                ZStack(alignment: .leading) {
                    // Faded with the slide, so nothing of it can show through while the chat covers it.
                    Drawer(model: model, link: link)
                        .frame(width: width)
                        .offset(x: (shift - width) * 0.25)
                        .opacity(shift > 0 ? 1 : 0)
                        .allowsHitTesting(shift > 0)
                    ChatView(model: model, link: link)
                        .frame(width: geo.size.width)
                        .background(Theme.bg.ignoresSafeArea())
                        .overlay {
                            if shift > 0 {
                                Theme.shade.opacity(0.28 * shift / width)
                                    .ignoresSafeArea()
                                    .onTapGesture { withAnimation(.snappy) { model.drawerOpen = false } }
                            }
                        }
                        // A hairline, not a shadow: a shadow around the whole screen is redrawn on every frame of a drag.
                        .overlay(alignment: .leading) {
                            if shift > 0 { Rectangle().fill(Theme.border).frame(width: 0.5).ignoresSafeArea() }
                        }
                        .offset(x: shift)
                }
                .background(Theme.bg.ignoresSafeArea())
                .scrollDisabled(sideways == true)
                .simultaneousGesture(
                    DragGesture(minimumDistance: 10)
                        .onChanged { g in
                            if sideways == nil { sideways = abs(g.translation.width) > abs(g.translation.height) }
                            guard sideways == true else { return }
                            model.swiped = Date()
                            // Anywhere on the chat, as in the ChatGPT app. A sideways scroll in a code
                            // block or a row of pictures dragged right opens it too.
                            drag = g.translation.width
                        }
                        .onEnded { g in
                            if sideways == true { model.swiped = Date() }
                            sideways = nil
                            let moved = drag
                            guard moved != 0 else { return }
                            let speed = g.predictedEndTranslation.width - g.translation.width
                            // One animation from where the finger left it: resetting the drag first
                            // snapped the chat back over the drawer for a frame before it slid open.
                            withAnimation(.snappy) {
                                drag = 0
                                model.drawerOpen = model.drawerOpen ? moved + speed > -width / 3 : moved + speed > width / 3
                            }
                        }
                )
                .sensoryFeedback(.selection, trigger: model.drawerOpen)
            }
        } else {
            PairView(model: model)
        }
    }
}
