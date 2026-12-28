import SwiftUI

/// What the views of one open session share.
struct SessionContext {
    let link: CoreLink
    let id: String
    let transcript: Transcript
}

/// A turn's items in order, with runs of tool calls drawn as one group.
struct ItemsView: View {
    let items: [Item]
    let session: SessionContext

    private enum Piece: Identifiable {
        case one(Item)
        case tools([ToolCall])

        var id: String {
            switch self {
            case .one(let item): return "\(item.id)"
            case .tools(let t): return "tools:\(t[0].call)"
            }
        }
    }

    private var pieces: [Piece] {
        var out: [Piece] = []
        var run: [ToolCall] = []
        for item in items {
            // Agent calls carry a subagent row of their own, so they stand alone.
            if case .tool(let t) = item, t.name != "Agent", t.name != "Task", t.name != "AskUserQuestion" {
                run.append(t)
                continue
            }
            if !run.isEmpty { out.append(.tools(run)) }
            run = []
            out.append(.one(item))
        }
        if !run.isEmpty { out.append(.tools(run)) }
        return out
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(pieces) { piece in
                switch piece {
                case .tools(let tools):
                    ToolGroup(tools: tools, session: session)
                case .one(let item):
                    one(item)
                }
            }
        }
    }

    @ViewBuilder
    private func one(_ item: Item) -> some View {
        switch item {
        case .text(let block):
            TextBlockView(block: block)
        case .tool(let tool):
            if tool.name == "AskUserQuestion" {
                EmptyView()
            } else if let sub = tool.children.compactMap({ if case .subagent(let s) = $0 { return s } else { return nil } }).first,
                tool.children.count == 1
            {
                SubagentRow(subagent: sub, session: session)
            } else {
                ToolGroup(tools: [tool], session: session)
            }
        case .question(let q):
            QuestionLine(question: q)
        case .subagent(let s):
            SubagentRow(subagent: s, session: session)
        case .prompt(let p):
            UserBubble(text: p.text, images: p.images, session: session)
        }
    }
}

struct TextBlockView: View {
    let block: TextBlock

    var body: some View {
        switch block.kind {
        case .thinking:
            ThinkingRow(block: block)
        case .message where block.plain:
            Mono(text: block.text)
        case .message:
            MarkdownView(text: block.text)
        }
    }
}

/// Thinking as one quiet line that opens to the text.
struct ThinkingRow: View {
    let block: TextBlock
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "brain")
                        .font(.system(size: 13))
                    Text(block.done ? "Thought" : "Thinking")
                        .font(Theme.small)
                        .modifier(Shimmer(active: !block.done))
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .foregroundStyle(Theme.textMute)
                .frame(minHeight: 30)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                HStack(alignment: .top, spacing: 12) {
                    Capsule().fill(Theme.border).frame(width: 2)
                    MarkdownView(text: block.text, font: Theme.small, color: Theme.textDim)
                }
                .fixedSize(horizontal: false, vertical: true)
                .transition(.opacity)
            }
        }
    }
}

/// An answered question as one line in the transcript. An open one waits in the card over the composer.
struct QuestionLine: View {
    let question: Question

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: icon)
                .font(.system(size: 13))
                .foregroundStyle(color)
            Text(text)
                .font(Theme.small)
                .foregroundStyle(Theme.textDim)
                .lineLimit(2)
        }
    }

    private var chosen: Choice? { question.choices.first { $0.id == question.answer } }

    private var icon: String {
        if !question.answered { return "hand.raised" }
        if question.answer == nil { return "minus.circle" }
        if question.questions != nil { return "checkmark.bubble" }
        return chosen?.kind == .reject ? "xmark.circle" : "checkmark.circle"
    }

    private var color: Color {
        if !question.answered { return Theme.warn }
        return chosen?.kind == .reject ? Theme.error : Theme.textMute
    }

    private var text: String {
        if !question.answered { return "Waiting for you: \(question.title)" }
        if question.answer == nil { return "Withdrawn: \(question.title)" }
        if let answers = question.answers {
            return answers.map { ($0.picked + ($0.other.map { [$0] } ?? [])).joined(separator: ", ") }.joined(separator: "  ")
        }
        return "\(chosen?.label ?? question.answer ?? ""): \(question.title)"
    }
}

/// A subagent the Agent tool started: what it was asked, how it went, and its own steps inside.
struct SubagentRow: View {
    let subagent: Subagent
    let session: SessionContext
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "person.2")
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.accent2)
                        .frame(width: 20)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(subagent.description.isEmpty ? (subagent.type ?? "Subagent") : subagent.description)
                            .font(Theme.small)
                            .foregroundStyle(Theme.text)
                            .lineLimit(1)
                        Text(detail)
                            .font(Theme.caption)
                            .foregroundStyle(Theme.textMute)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 8)
                    state
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 52)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                VStack(alignment: .leading, spacing: 12) {
                    if let prompt = subagent.prompt {
                        MarkdownView(text: prompt, font: Theme.small, color: Theme.textDim)
                    }
                    ItemsView(items: subagent.items, session: session)
                    if let summary = subagent.ended?.summary {
                        MarkdownView(text: summary, font: Theme.small)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 12)
            }
        }
        .background(Theme.surface.opacity(0.55), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.border.opacity(0.5), lineWidth: 0.5))
    }

    private var detail: String {
        var parts: [String] = []
        if let type = subagent.type { parts.append(type) }
        if let model = subagent.model { parts.append(Names.model(model)) }
        if let tokens = subagent.progressTokens { parts.append("\(tokens / 1000)k tokens") }
        if subagent.background { parts.append("background") }
        return parts.joined(separator: "   ")
    }

    @ViewBuilder
    private var state: some View {
        switch subagent.ended?.outcome {
        case nil: ProgressView().controlSize(.small).tint(Theme.textMute)
        case "completed": Image(systemName: "checkmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.success)
        case "stopped": Image(systemName: "stop.circle").font(.system(size: 13)).foregroundStyle(Theme.textMute)
        default: Image(systemName: "exclamationmark.circle").font(.system(size: 13)).foregroundStyle(Theme.error)
        }
    }
}

/// A soft sweep of light over text that is still coming.
struct Shimmer: ViewModifier {
    let active: Bool
    @State private var phase: CGFloat = -1

    func body(content: Content) -> some View {
        if active {
            content
                .overlay(
                    GeometryReader { geo in
                        LinearGradient(
                            colors: [.clear, Theme.text.opacity(0.55), .clear], startPoint: .leading, endPoint: .trailing
                        )
                        .frame(width: geo.size.width * 0.6)
                        .offset(x: phase * geo.size.width * 1.4)
                        .animation(.linear(duration: 1.4).repeatForever(autoreverses: false), value: phase)
                    }
                    .mask(content)
                )
                .onAppear { phase = 1 }
        } else {
            content
        }
    }
}
