import SwiftUI

/// A question that waits for a person, over the composer: a permission with a full-width button
/// per choice, or the agent's own questions one page at a time.
struct AskCard: View {
    let question: Question
    let context: SessionContext
    @State private var answered = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let questions = question.questions, !questions.isEmpty {
                Questions(question: question, questions: questions, context: context, done: { answered += 1 })
            } else {
                permission
            }
        }
        .padding(16)
        .background {
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(Theme.raised)
                .shadow(color: Theme.shade.opacity(0.12), radius: 16, y: 6)
        }
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(Theme.accent.opacity(0.45), lineWidth: 1))
        .sensoryFeedback(.warning, trigger: question.ask)
        .sensoryFeedback(.selection, trigger: answered)
    }

    private var tool: ToolCall? {
        func find(_ items: [Item]) -> ToolCall? {
            for item in items {
                if case .tool(let t) = item, t.call == question.call { return t }
                if let t = find(item.inner) { return t }
            }
            return nil
        }
        for turn in context.transcript.turns.reversed() where turn.ended == nil {
            if let t = find(turn.items) { return t }
        }
        return nil
    }

    @ViewBuilder
    private var permission: some View {
        HStack(spacing: 8) {
            Image(systemName: tool.map { ToolText.icon($0.name) } ?? "hand.raised")
                .foregroundStyle(Theme.accent)
            Text(question.subagent == nil ? "Allow this?" : "A subagent asks")
                .font(Theme.caption.weight(.semibold))
                .foregroundStyle(Theme.accent)
        }
        Text(question.title)
            .font(Theme.body.weight(.semibold))
            .foregroundStyle(Theme.text)
            .fixedSize(horizontal: false, vertical: true)
        if let tool, let preview = preview(tool) {
            Mono(text: preview, limit: 6)
        }
        VStack(spacing: 8) {
            ForEach(question.choices) { choice in
                Button {
                    answer(choice.id)
                } label: {
                    Text(choice.label)
                        .font(Theme.body.weight(choice.kind == .allow ? .semibold : .regular))
                        .foregroundStyle(foreground(choice.kind))
                        .frame(maxWidth: .infinity)
                        .frame(height: 48)
                        .background(background(choice.kind), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.top, 2)
    }

    private func preview(_ tool: ToolCall) -> String? {
        if let command = tool.input["command"]?.string { return command }
        if let path = tool.input["file_path"]?.string { return path }
        if let url = tool.input["url"]?.string { return url }
        if let plan = tool.input["plan"]?.string { return plan }
        return nil
    }

    private func foreground(_ kind: Choice.Kind) -> Color {
        switch kind {
        case .allow: return Theme.onAccent
        case .allowAlways: return Theme.text
        case .reject: return Theme.error
        }
    }

    private func background(_ kind: Choice.Kind) -> Color {
        switch kind {
        case .allow: return Theme.accent
        case .allowAlways: return Theme.surface
        case .reject: return Theme.surface.opacity(0.5)
        }
    }

    private func answer(_ choice: String) {
        answered += 1
        Task {
            await context.link.request(["type": "answer", "session": JSON(context.id), "ask": JSON(question.ask), "choice": JSON(choice)])
        }
    }
}

/// AskUserQuestion: one question a page, options as rows, an answer of one's own, then send.
private struct Questions: View {
    let question: Question
    let questions: [AskQuestion]
    let context: SessionContext
    let done: () -> Void
    @State private var page = 0
    @State private var picked: [Set<String>] = []
    @State private var other: [String] = []

    var body: some View {
        let q = questions[min(page, questions.count - 1)]
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(q.header.isEmpty ? "Question" : q.header)
                    .font(Theme.caption.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Theme.accent.opacity(0.14), in: Capsule())
                Spacer()
                if questions.count > 1 {
                    Text("\(page + 1) of \(questions.count)")
                        .font(Theme.caption)
                        .foregroundStyle(Theme.textMute)
                }
            }
            Text(q.question)
                .font(Theme.body.weight(.semibold))
                .foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 6) {
                ForEach(q.options, id: \.self) { option in
                    let on = picks.contains(option.label)
                    Button {
                        toggle(option.label, multi: q.multiSelect)
                    } label: {
                        HStack(alignment: .top, spacing: 10) {
                            Image(systemName: q.multiSelect ? (on ? "checkmark.square.fill" : "square") : (on ? "largecircle.fill.circle" : "circle"))
                                .foregroundStyle(on ? Theme.accent : Theme.textMute)
                                .font(.system(size: 17))
                            VStack(alignment: .leading, spacing: 2) {
                                Text(option.label).font(Theme.body).foregroundStyle(Theme.text)
                                if !option.description.isEmpty {
                                    Text(option.description).font(Theme.caption).foregroundStyle(Theme.textDim)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(12)
                        .frame(minHeight: 48)
                        .background(on ? Theme.accent.opacity(0.1) : Theme.surface.opacity(0.6), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
                TextField("Or say something else", text: otherBinding, axis: .vertical)
                    .font(Theme.body)
                    .lineLimit(1...3)
                    .padding(12)
                    .background(Theme.surface.opacity(0.6), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            HStack(spacing: 8) {
                Button("Skip") { send(dismiss: true) }
                    .font(Theme.body)
                    .foregroundStyle(Theme.textDim)
                    .frame(height: 48)
                    .padding(.horizontal, 16)
                Button {
                    if page + 1 < questions.count { withAnimation(.snappy) { page += 1 } } else { send(dismiss: false) }
                } label: {
                    Text(page + 1 < questions.count ? "Next" : "Send")
                        .font(Theme.body.weight(.semibold))
                        .foregroundStyle(Theme.onAccent)
                        .frame(maxWidth: .infinity)
                        .frame(height: 48)
                        .background(Theme.accent, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .onAppear {
            picked = Array(repeating: [], count: questions.count)
            other = Array(repeating: "", count: questions.count)
        }
    }

    private var picks: Set<String> { page < picked.count ? picked[page] : [] }

    private var otherBinding: Binding<String> {
        Binding(get: { page < other.count ? other[page] : "" }, set: { if page < other.count { other[page] = $0 } })
    }

    private func toggle(_ label: String, multi: Bool) {
        guard page < picked.count else { return }
        if multi {
            if picked[page].contains(label) { picked[page].remove(label) } else { picked[page].insert(label) }
        } else {
            picked[page] = picked[page].contains(label) ? [] : [label]
        }
    }

    private func send(dismiss: Bool) {
        done()
        var body: [String: JSON] = ["type": "answer", "session": JSON(context.id), "ask": JSON(question.ask)]
        if dismiss {
            body["choice"] = JSON(Protocol.dismissChoice)
        } else {
            body["choice"] = JSON(Protocol.answerChoice)
            body["answers"] = .array(
                questions.indices.map { i in
                    let order = questions[i].options.map(\.label).filter { picked[i].contains($0) }
                    let typed = other[i].trimmingCharacters(in: .whitespacesAndNewlines)
                    return QuestionAnswer(picked: order, other: typed.isEmpty ? nil : typed).json
                })
        }
        Task { await context.link.request(body) }
    }
}
