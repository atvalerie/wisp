import PhotosUI
import SwiftUI
import UIKit

/// What sits over the bottom of the chat: a notice, the question waiting, prompts queued, the composer.
struct BottomStack: View {
    let link: CoreLink
    let context: SessionContext

    var body: some View {
        let t = context.transcript
        VStack(spacing: 8) {
            if let notice = link.notice {
                Notice(text: notice) { link.notice = nil }
            }
            if let q = t.waiting {
                AskCard(question: q, context: context)
                    .id(q.ask)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if let queue = t.agent?.queue, !queue.isEmpty {
                Queued(queue: queue, context: context)
            }
            Composer(context: context)
        }
        .padding(.horizontal, 10)
        .padding(.bottom, 6)
        .animation(.snappy, value: t.waiting?.ask)
        .background(alignment: .bottom) {
            LinearGradient(colors: [Theme.bg.opacity(0), Theme.bg], startPoint: .top, endPoint: .center)
                .ignoresSafeArea()
                .allowsHitTesting(false)
        }
    }
}

struct Composer: View {
    let context: SessionContext
    @State private var text = ""
    @State private var picked: [PhotosPickerItem] = []
    @State private var images: [Picture] = []
    @State private var sent = 0
    @State private var stopped = 0
    @FocusState private var focused: Bool

    struct Picture: Identifiable {
        let id = UUID()
        let preview: UIImage
        let base64: String
    }

    private var running: Bool { context.transcript.running }
    private var empty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && images.isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !images.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(images) { p in
                            Image(uiImage: p.preview)
                                .resizable()
                                .scaledToFill()
                                .frame(width: 64, height: 64)
                                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .overlay(alignment: .topTrailing) {
                                    Button {
                                        images.removeAll { $0.id == p.id }
                                    } label: {
                                        Image(systemName: "xmark.circle.fill")
                                            .symbolRenderingMode(.palette)
                                            .foregroundStyle(Theme.onAccent, Theme.text.opacity(0.7))
                                            .font(.system(size: 18))
                                    }
                                    .offset(x: 5, y: -5)
                                }
                        }
                    }
                    .padding(.top, 6)
                    .padding(.horizontal, 4)
                }
            }
            HStack(alignment: .bottom, spacing: 6) {
                PhotosPicker(selection: $picked, maxSelectionCount: 4, matching: .images) {
                    Image(systemName: "plus")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(Theme.textDim)
                        .frame(width: 36, height: 36)
                }
                .accessibilityLabel("Add a picture")
                TextField(running ? "Queue a message" : "Message", text: $text, axis: .vertical)
                    .font(Theme.body)
                    .foregroundStyle(Theme.text)
                    .tint(Theme.accent)
                    .lineLimit(1...6)
                    .focused($focused)
                    .padding(.vertical, 8)
                action
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        // The shadow is the shape's, not the view's, which would be drawn offscreen on every scroll frame.
        .background {
            RoundedRectangle(cornerRadius: Theme.composerRadius, style: .continuous)
                .fill(Theme.raised)
                .shadow(color: Theme.shade.opacity(0.08), radius: 12, y: 4)
        }
        .overlay(RoundedRectangle(cornerRadius: Theme.composerRadius, style: .continuous).stroke(Theme.border.opacity(0.7), lineWidth: 0.5))
        .sensoryFeedback(.impact(weight: .medium), trigger: sent)
        .sensoryFeedback(.impact(weight: .light), trigger: stopped)
        .onChange(of: picked) { _, items in
            Task { await load(items) }
        }
    }

    @ViewBuilder
    private var action: some View {
        if running && empty {
            Button {
                stopped += 1
                Task { await context.link.request(["type": "cancel", "session": JSON(context.id)]) }
            } label: {
                Image(systemName: "stop.fill")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(Theme.bg)
                    .frame(width: 36, height: 36)
                    .background(Theme.text, in: Circle())
            }
            .accessibilityLabel("Stop")
        } else {
            Button(action: send) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(empty ? Theme.textMute : Theme.onAccent)
                    .frame(width: 36, height: 36)
                    .background(empty ? Theme.surface : Theme.accent, in: Circle())
            }
            .disabled(empty)
            .accessibilityLabel(running ? "Queue" : "Send")
        }
    }

    private func send() {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty || !images.isEmpty else { return }
        var request: [String: JSON] = ["type": "prompt", "session": JSON(context.id), "text": JSON(body)]
        if !images.isEmpty {
            request["images"] = .array(images.map { ["mime": "image/jpeg", "data": JSON($0.base64)] })
        }
        let kept = (text, images)
        text = ""
        images = []
        picked = []
        sent += 1
        Task {
            if await context.link.request(request) == nil {
                // Refused or not connected: the text comes back so nothing typed is lost.
                text = kept.0
                images = kept.1
            }
        }
    }

    private func load(_ items: [PhotosPickerItem]) async {
        var out: [Picture] = []
        for item in items {
            guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data),
                let jpeg = Pictures.jpeg(image)
            else { continue }
            out.append(Picture(preview: image, base64: jpeg.base64EncodedString()))
        }
        images = out
    }
}

enum Pictures {
    /// A JPEG under the core's picture limit, scaled down until it fits.
    static func jpeg(_ image: UIImage) -> Data? {
        var side: CGFloat = 2048
        while side >= 512 {
            let scale = min(1, side / max(image.size.width, image.size.height))
            let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let scaled = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
            if let data = scaled.jpegData(compressionQuality: 0.82), data.count <= Protocol.maxImageBytes { return data }
            side /= 1.5
        }
        return nil
    }
}

/// Prompts waiting for the running turn, each one taken back with a tap.
private struct Queued: View {
    let queue: [QueuedPrompt]
    let context: SessionContext

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(queue) { q in
                HStack(spacing: 8) {
                    Image(systemName: q.held ? "pause.circle" : "clock")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.textMute)
                    Text(q.text)
                        .font(Theme.small)
                        .foregroundStyle(Theme.textDim)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Button {
                        Task { await context.link.request(["type": "unqueue", "session": JSON(context.id), "queued": JSON(q.queued)]) }
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Theme.textMute)
                            .frame(width: 30, height: 30)
                    }
                    .accessibilityLabel("Take back")
                }
                .padding(.leading, 14)
                .padding(.trailing, 4)
                .background(Theme.surface, in: Capsule())
            }
        }
    }
}

struct Notice: View {
    let text: String
    let close: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.circle")
                .foregroundStyle(Theme.warn)
            Text(text)
                .font(Theme.small)
                .foregroundStyle(Theme.text)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.textMute)
            }
            .accessibilityLabel("Dismiss")
        }
        .padding(12)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .task {
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            close()
        }
    }
}
