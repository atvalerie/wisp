import SwiftUI

/// A run of tool calls with no text between them, in one quiet card. A long finished run folds
/// to one line, as the Claude app folds its steps.
struct ToolGroup: View {
    let tools: [ToolCall]
    let session: SessionContext
    @State private var open = false

    private var running: Bool { tools.contains { $0.result == nil } }
    private var folds: Bool { tools.count >= 4 && !running }

    var body: some View {
        VStack(spacing: 0) {
            if folds {
                Button {
                    withAnimation(.snappy) { open.toggle() }
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "square.stack.3d.up")
                            .font(.system(size: 14))
                            .foregroundStyle(Theme.textMute)
                            .frame(width: 20)
                        Text(ToolText.steps(tools))
                            .font(Theme.small)
                            .foregroundStyle(Theme.textDim)
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Theme.textMute)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    .padding(.horizontal, 14)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            if !folds || open {
                ForEach(Array(tools.enumerated()), id: \.element.call) { index, tool in
                    if index > 0 || folds { Divider().overlay(Theme.border.opacity(0.5)).padding(.leading, 44) }
                    ToolRow(tool: tool, session: session)
                }
            }
        }
        .background(Theme.surface.opacity(0.55), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.border.opacity(0.5), lineWidth: 0.5))
    }
}

struct ToolRow: View {
    let tool: ToolCall
    let session: SessionContext
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: ToolText.icon(tool.name))
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.textMute)
                        .frame(width: 20)
                    Text(tool.title.isEmpty ? tool.name : tool.title)
                        .font(Theme.small)
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer(minLength: 8)
                    status
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                ToolDetail(tool: tool, session: session)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 12)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
    }

    @ViewBuilder
    private var status: some View {
        if let r = tool.result {
            HStack(spacing: 6) {
                let summary = ToolText.summary(tool)
                if !summary.isEmpty {
                    Text(summary)
                        .font(Theme.caption.monospacedDigit())
                        .foregroundStyle(Theme.textMute)
                        .lineLimit(1)
                }
                if r.denied != nil {
                    Image(systemName: "hand.raised.slash").font(.system(size: 12)).foregroundStyle(Theme.warn)
                } else if !r.ok {
                    Image(systemName: "xmark.circle.fill").font(.system(size: 13)).foregroundStyle(Theme.error)
                }
            }
        } else {
            ProgressView().controlSize(.small).tint(Theme.textMute)
        }
    }
}

/// Words and symbols for tool calls, as src/tui/summaries.ts says them.
enum ToolText {
    static func icon(_ name: String) -> String {
        switch name {
        case "Bash", "shell", "exec", "local_shell": return "terminal"
        case "Read": return "doc.text"
        case "Write": return "doc.badge.plus"
        case "Edit", "MultiEdit", "apply_patch": return "pencil"
        case "Grep": return "magnifyingglass"
        case "Glob", "LS": return "folder"
        case "WebFetch": return "globe"
        case "WebSearch", "web_search": return "network"
        case "Agent", "Task": return "person.2"
        case "TodoWrite", "update_plan": return "checklist"
        case "ExitPlanMode": return "list.bullet.clipboard"
        case "AskUserQuestion": return "questionmark.bubble"
        case "NotebookEdit": return "book"
        default: return name.hasPrefix("mcp__") ? "puzzlepiece.extension" : "wrench.and.screwdriver"
        }
    }

    static func summary(_ tool: ToolCall) -> String {
        guard let r = tool.result else { return "" }
        if r.images.count > 1 { return "\(r.images.count) images" }
        if r.images.count == 1 { return "image" }
        if let c = r.change, ["Edit", "MultiEdit", "Write"].contains(tool.name) { return "+\(c.added) \u{2212}\(c.removed)" }
        let lines = r.text.split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        if lines.isEmpty { return "" }
        switch tool.name {
        case "Write": return ""
        case "Read": return count(lines.count, "line")
        case "Bash":
            if lines.count == 1 && lines[0].count <= 28 { return String(lines[0]) }
            return count(lines.count, "line")
        case "Grep":
            if r.text.hasPrefix("Found "), let n = Int(r.text.dropFirst(6).prefix { $0.isNumber }) { return count(n, "file") }
            if r.text.hasPrefix("No matches") || r.text.hasPrefix("No files") { return "no matches" }
            return count(lines.count, "match", "matches")
        case "Glob": return r.text.hasPrefix("No files found") ? "no files" : count(lines.count, "file")
        default: return ""
        }
    }

    /// "Ran 3 commands, edited 2 files" for a folded run.
    static func steps(_ tools: [ToolCall]) -> String {
        var ran = 0
        var read = 0
        var edited = Set<String>()
        var searched = 0
        var other = 0
        for t in tools {
            switch t.name {
            case "Bash", "shell", "exec", "local_shell": ran += 1
            case "Read": read += 1
            case "Edit", "MultiEdit", "Write", "apply_patch": edited.insert(t.input["file_path"]?.string ?? t.call)
            case "Grep", "Glob", "WebSearch", "WebFetch": searched += 1
            default: other += 1
            }
        }
        var parts: [String] = []
        if ran > 0 { parts.append("ran \(count(ran, "command"))") }
        if !edited.isEmpty { parts.append("edited \(count(edited.count, "file"))") }
        if read > 0 { parts.append("read \(count(read, "file"))") }
        if searched > 0 { parts.append("searched \(searched == 1 ? "once" : "\(searched) times")") }
        if other > 0 { parts.append(count(other, "other step")) }
        let text = parts.joined(separator: ", ")
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    static func count(_ n: Int, _ one: String, _ many: String? = nil) -> String {
        "\(n) \(n == 1 ? one : many ?? one + "s")"
    }
}
