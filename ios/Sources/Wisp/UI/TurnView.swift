import SwiftUI
import UIKit

/// One turn: the prompt in a bubble on the right, then the agent's answer with no bubble.
struct TurnView: View {
    let turn: Turn
    let session: SessionContext
    let last: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            UserBubble(text: turn.prompt, images: turn.images, session: session, from: turn.from, notice: turn.notice)
            ItemsView(items: turn.items, session: session)
            if let ended = turn.ended { footer(ended) }
        }
    }

    @ViewBuilder
    private func footer(_ ended: Turn.Ended) -> some View {
        HStack(spacing: 14) {
            switch ended.reason {
            case "cancelled":
                Label("Stopped", systemImage: "stop.circle").foregroundStyle(Theme.textMute)
            case "failed", "refused", "max_tokens":
                Label(ended.message ?? reasonText(ended.reason), systemImage: "exclamationmark.triangle")
                    .foregroundStyle(Theme.error)
                    .lineLimit(3)
            default:
                if let text = lastMessage {
                    CopyButton(text: text)
                }
                if last, ended.at > turn.at, ended.at - turn.at > 10_000 {
                    Text("Worked \(Duration.text(ms: ended.at - turn.at))")
                        .foregroundStyle(Theme.textMute)
                }
            }
        }
        .font(Theme.caption)
    }

    private func reasonText(_ reason: String) -> String {
        switch reason {
        case "refused": return "The model refused"
        case "max_tokens": return "Hit the output limit"
        default: return "The turn failed"
        }
    }

    private var lastMessage: String? {
        for item in turn.items.reversed() {
            if case .text(let b) = item, b.kind == .message, !b.text.isEmpty { return b.text }
        }
        return nil
    }
}

struct CopyButton: View {
    let text: String
    @State private var copied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = text
            copied = true
            Task {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                copied = false
            }
        } label: {
            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                .font(.system(size: 14))
                .foregroundStyle(Theme.textMute)
                .frame(width: 30, height: 30)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.success, trigger: copied) { _, now in now }
        .accessibilityLabel("Copy")
    }
}

/// What a person sent, in a soft bubble on the right, with its pictures above it.
struct UserBubble: View {
    let text: String
    let images: [ImageRef]
    let session: SessionContext
    var from: String? = nil
    var notice = false

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if let from {
                Text(notice ? "About \(from)" : "From \(from)")
                    .font(Theme.caption)
                    .foregroundStyle(Theme.textMute)
            }
            if !images.isEmpty {
                // Scrolls sideways past two: fixed-size pictures in a row would push the bubble off screen.
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(images, id: \.path) { image in
                            CoreImage(ref: image, session: session)
                                .frame(width: 120, height: 120)
                                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                    }
                }
                .defaultScrollAnchor(.trailing)
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                .frame(height: 120)
            }
            if !text.isEmpty {
                Text(text)
                    .font(Theme.body)
                    .foregroundStyle(Theme.text)
                    .lineSpacing(3)
                    .textSelection(.enabled)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(Theme.bubble, in: RoundedRectangle(cornerRadius: Theme.bubbleRadius, style: .continuous))
                    .contextMenu {
                        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
                    }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
    }
}

/// A picture stored on the core, fetched once with `read_image` and kept for the session.
struct CoreImage: View {
    let ref: ImageRef
    let session: SessionContext
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Theme.surface
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Image(systemName: "photo").foregroundStyle(Theme.textMute)
            }
        }
        .task(id: ref.path) {
            if let kept = ImageCache.shared.object(forKey: ref.path as NSString) {
                image = kept
                return
            }
            guard let r = await session.link.request(["type": "read_image", "session": JSON(session.id), "path": JSON(ref.path)]),
                let data = r["data"]?.string.flatMap({ Data(base64Encoded: $0) }), let made = UIImage(data: data)
            else { return }
            ImageCache.shared.setObject(made, forKey: ref.path as NSString)
            image = made
        }
    }
}

enum ImageCache {
    static let shared = NSCache<NSString, UIImage>()
}

enum Duration {
    /// `42s`, `3m 12s`, `1h 4m`.
    static func text(ms: Double) -> String {
        let s = Int(ms / 1000)
        if s < 60 { return "\(s)s" }
        if s < 3600 { return "\(s / 60)m \(s % 60)s" }
        return "\(s / 3600)h \((s % 3600) / 60)m"
    }

    /// When something last changed, as the drawer says it: `now`, `5m`, `3h`, `2d`, then a date.
    static func ago(ms: Double, now: Date = Date()) -> String {
        let s = now.timeIntervalSince1970 - ms / 1000
        if s < 60 { return "now" }
        if s < 3600 { return "\(Int(s / 60))m" }
        if s < 86400 { return "\(Int(s / 3600))h" }
        if s < 7 * 86400 { return "\(Int(s / 86400))d" }
        return day.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    private static let day: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "MMM d"
        return f
    }()
}
