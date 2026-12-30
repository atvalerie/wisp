import SwiftUI

/// The conversation. It opens on the newest messages, follows a streaming answer while the reader
/// is at the bottom, and stops following the moment they scroll up.
struct TranscriptList: View {
    let view: SessionView
    let context: SessionContext
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var atBottom = true

    var body: some View {
        let t = view.transcript
        if view.replaying {
            VStack(spacing: 10) {
                ProgressView().tint(Theme.textMute)
                if !t.turns.isEmpty {
                    Text(ToolText.count(t.turns.count, "turn"))
                        .font(Theme.caption.monospacedDigit())
                        .foregroundStyle(Theme.textMute)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            list(t)
        }
    }

    private func list(_ t: Transcript) -> some View {
        ScrollView {
            // Not lazy: a lazy stack guesses the heights of rows it hasn't drawn, and the bottom
            // it scrolls to moves as the guesses are corrected (kb/ios-transcript-scroll.md).
            VStack(alignment: .leading, spacing: 28) {
                if view.loaded && t.turns.isEmpty && !view.catchingUp {
                    EmptySession(transcript: t)
                }
                if t.outlined > 0 {
                    Button {
                        Task { await context.link.earlier() }
                    } label: {
                        Text(t.outlined == 1 ? "1 earlier turn" : "\(t.outlined) earlier turns")
                            .font(Theme.caption)
                            .foregroundStyle(Theme.textMute)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.plain)
                }
                ForEach(t.whole) { turn in
                    TurnView(turn: turn, session: context, last: turn === t.turns.last)
                }
                if t.running {
                    Working(transcript: t)
                }
            }
            .padding(.horizontal, Theme.gutter)
            .padding(.top, 20)
            .padding(.bottom, 28)
        }
        .scrollPosition($position)
        // SwiftUI keeps the bottom in place as text streams in while the reader is there, and
        // keeps the reader's place otherwise, also while lazy rows above get their real heights.
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(atBottom ? .bottom : .top, for: .sizeChanges)
        .onAppear {
            // Back from loading the earlier turns: the turn that was first stays first.
            guard let seq = view.reveal else { return }
            view.reveal = nil
            position.scrollTo(id: seq, anchor: .top)
        }
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: Bool.self) { g in
            g.contentSize.height - g.visibleRect.maxY < 80
        } action: { _, near in
            atBottom = near
        }
        .onChange(of: t.turns.count) { before, after in
            // A new prompt brings the reader down to it, unless it came from elsewhere while they read.
            guard after > before, atBottom || t.turns.last?.from == nil else { return }
            position.scrollTo(edge: .bottom)
        }
        .overlay(alignment: .bottom) {
            NewestButton(shown: !atBottom) { position.scrollTo(edge: .bottom) }
        }
        .overlay {
            if !view.loaded || (view.catchingUp && t.turns.isEmpty) {
                ProgressView().tint(Theme.textMute)
            }
        }
    }
}

/// Back to the newest text, shown once the reader has scrolled up.
private struct NewestButton: View {
    let shown: Bool
    let go: () -> Void

    var body: some View {
        ZStack {
            if shown {
                Button {
                    withAnimation(.snappy) { go() }
                } label: {
                    Image(systemName: "arrow.down")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.text)
                        .frame(width: 38, height: 38)
                        .background(Theme.raised, in: Circle())
                        .overlay(Circle().stroke(Theme.border, lineWidth: 0.5))
                        .shadow(color: Theme.shade.opacity(0.15), radius: 8, y: 2)
                }
                .padding(.bottom, 10)
                .transition(.scale.combined(with: .opacity))
                .accessibilityLabel("Newest")
            }
        }
        .frame(maxWidth: .infinity)
        .animation(.snappy, value: shown)
    }
}

/// The agent is at work: a breathing mark, and what it's doing when it says.
struct Working: View {
    let transcript: Transcript

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "sparkle")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(Theme.accent)
                .symbolEffect(.breathe, options: .repeating)
            if let turn = transcript.turns.last, turn.ended == nil {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(label(turn, context.date))
                        .font(Theme.small)
                        .foregroundStyle(Theme.textMute)
                        .monospacedDigit()
                }
            }
        }
        .padding(.top, 2)
    }

    private func label(_ turn: Turn, _ now: Date) -> String {
        let ms = now.timeIntervalSince1970 * 1000 - turn.at
        let queued = transcript.agent?.queue.count ?? 0
        var parts = [turn.cancelRequested ? "Stopping" : "Working", Duration.text(ms: max(0, ms))]
        if queued > 0 { parts.append("\(queued) queued") }
        return parts.joined(separator: "   ")
    }
}

/// A session with no turn yet: where it runs and who answers.
private struct EmptySession: View {
    let transcript: Transcript

    var body: some View {
        VStack(spacing: 10) {
            WispMark(size: 44)
            Text(Names.folder(transcript.cwd))
                .font(.system(size: 22, weight: .semibold))
                .foregroundStyle(Theme.text)
            Text(transcript.cwd)
                .font(Theme.caption)
                .foregroundStyle(Theme.textMute)
                .lineLimit(1)
                .truncationMode(.head)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 120)
    }
}
