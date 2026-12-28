import SwiftUI

/// wisp's mark in the accent, as the web page's header shows it. The art is WispArt.
struct WispMark: View {
    var size: CGFloat = 48

    var body: some View {
        WispShape()
            .fill(Theme.accent)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

struct WispShape: Shape {
    func path(in r: CGRect) -> Path {
        let side = min(r.width, r.height)
        let origin = CGPoint(x: r.midX - side / 2, y: r.midY - side / 2)
        func p(_ u: CGPoint) -> CGPoint { CGPoint(x: origin.x + u.x * side, y: origin.y + u.y * side) }
        var path = Path()
        path.addLines(WispArt.outline.map(p))
        path.closeSubpath()
        for (centre, radius) in WispArt.dots {
            let c = p(centre)
            let rr = radius * side
            path.addEllipse(in: CGRect(x: c.x - rr, y: c.y - rr, width: rr * 2, height: rr * 2))
        }
        return path
    }
}
