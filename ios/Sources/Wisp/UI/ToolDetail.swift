import SwiftUI

/// What an opened tool call shows, by tool: the command and its output, a diff, the file read.
/// A tool not listed shows its input's fields and its result.
struct ToolDetail: View {
    let tool: ToolCall
    let session: SessionContext

    private var input: JSON { tool.input }
    private var result: ToolResult? { tool.result }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let denied = result?.denied {
                Label(denied ?? "Refused by a rule or the mode", systemImage: "hand.raised.slash")
                    .font(Theme.caption)
                    .foregroundStyle(Theme.warn)
            }
            content
            if !tool.children.isEmpty {
                ItemsView(items: tool.children, session: session)
                    .padding(.leading, 6)
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch tool.name {
        case "Bash", "shell", "exec", "local_shell":
            Mono(text: input["command"]?.string ?? input.pretty, prefix: "$ ")
            output
        case "Edit", "MultiEdit", "Write":
            if let change = result?.change, !change.hunks.isEmpty {
                DiffView(path: change.path, hunks: change.hunks)
            } else if tool.name == "Write" {
                path
                Mono(text: input["content"]?.string ?? "", limit: 30)
            } else {
                DiffView(path: input["file_path"]?.string ?? "", hunks: guessHunks())
            }
            if result?.ok == false { output }
        case "Read":
            path
            if result?.ok == true { Mono(text: unnumbered(result?.text ?? ""), limit: 30) } else { output }
        case "Grep", "Glob":
            Text([input["pattern"]?.string, input["path"]?.string].compactMap { $0 }.joined(separator: "  "))
                .font(Theme.mono)
                .foregroundStyle(Theme.textDim)
            output
        case "Agent", "Task":
            MarkdownView(text: input["prompt"]?.string ?? input["description"]?.string ?? "", font: Theme.small, color: Theme.textDim)
        case "ExitPlanMode":
            MarkdownView(text: input["plan"]?.string ?? "", font: Theme.small)
        case "TodoWrite":
            Todos(todos: input["todos"]?.array ?? [])
        default:
            Mono(text: input.pretty, limit: 20)
            output
        }
    }

    @ViewBuilder
    private var path: some View {
        if let p = input["file_path"]?.string {
            Text(p).font(Theme.caption).foregroundStyle(Theme.textMute).lineLimit(1).truncationMode(.head)
        }
    }

    @ViewBuilder
    private var output: some View {
        if let r = result, !r.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Mono(text: r.text, limit: 40, color: r.ok ? Theme.textDim : Theme.error)
        }
    }

    private func guessHunks() -> [Hunk] {
        let edits = input["edits"]?.array ?? [input]
        return edits.map { e in
            let old = (e["old_string"]?.string ?? "").components(separatedBy: "\n").map { "-" + $0 }
            let new = (e["new_string"]?.string ?? "").components(separatedBy: "\n").map { "+" + $0 }
            return Hunk(oldStart: 0, newStart: 0, lines: old + new)
        }
    }

    /// Read results come numbered as `  12\tline`: the numbers go.
    private func unnumbered(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false).map { line in
            guard let tab = line.firstIndex(of: "\t"), line[..<tab].trimmingCharacters(in: .whitespaces).allSatisfy(\.isNumber) else {
                return String(line)
            }
            return String(line[line.index(after: tab)...])
        }.joined(separator: "\n")
    }
}

/// Monospaced text in a code card, cut at `limit` lines with a way to see the rest.
struct Mono: View {
    let text: String
    var prefix = ""
    var limit = 0
    var color: Color = Theme.text
    @State private var all = false

    var body: some View {
        let lines = text.trimmingCharacters(in: .newlines).components(separatedBy: "\n")
        let cut = limit > 0 && lines.count > limit && !all
        VStack(alignment: .leading, spacing: 6) {
            ScrollView(.horizontal, showsIndicators: false) {
                Text(prefix + (cut ? lines.prefix(limit).joined(separator: "\n") : lines.joined(separator: "\n")))
                    .font(Theme.mono)
                    .foregroundStyle(color)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(10)
            }
            if cut {
                Button("\(lines.count - limit) more lines") { all = true }
                    .font(Theme.caption)
                    .foregroundStyle(Theme.accent)
                    .padding(.horizontal, 10)
                    .padding(.bottom, 8)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.code, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

struct DiffView: View {
    let path: String
    let hunks: [Hunk]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !path.isEmpty {
                Text(path).font(Theme.caption).foregroundStyle(Theme.textMute).lineLimit(1).truncationMode(.head)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(hunks.enumerated()), id: \.offset) { index, hunk in
                        if index > 0 { Text("\u{22EF}").font(Theme.mono).foregroundStyle(Theme.textMute).padding(.vertical, 2) }
                        ForEach(Array(hunk.lines.enumerated()), id: \.offset) { _, line in
                            row(line)
                        }
                    }
                }
                .padding(.vertical, 8)
            }
            .background(Theme.code, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }

    private func row(_ line: String) -> some View {
        let sign = line.first.map(String.init) ?? " "
        let role: Color? = sign == "+" ? Theme.success : sign == "-" ? Theme.error : nil
        return HStack(spacing: 8) {
            Text(sign == "+" || sign == "-" ? sign : " ").foregroundStyle(role ?? Theme.textMute)
            Text(String(line.dropFirst())).foregroundStyle(Theme.text)
        }
        .font(Theme.mono)
        .padding(.horizontal, 10)
        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
        .background(role.map { $0.opacity(0.13) } ?? .clear)
        .fixedSize(horizontal: true, vertical: false)
    }
}

private struct Todos: View {
    let todos: [JSON]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(todos.enumerated()), id: \.offset) { _, t in
                let status = t["status"]?.string ?? "pending"
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: status == "completed" ? "checkmark.circle.fill" : status == "in_progress" ? "circle.dotted" : "circle")
                        .foregroundStyle(status == "completed" ? Theme.success : status == "in_progress" ? Theme.accent : Theme.textMute)
                        .font(.system(size: 13))
                    Text(t["content"]?.string ?? "")
                        .font(Theme.small)
                        .foregroundStyle(status == "completed" ? Theme.textMute : Theme.text)
                        .strikethrough(status == "completed", color: Theme.textMute)
                }
            }
        }
    }
}

extension JSON {
    /// Indented JSON for a person, keys in order.
    var pretty: String {
        func render(_ j: JSON, _ indent: String) -> String {
            switch j {
            case .object(let o) where !o.isEmpty:
                let inner = indent + "  "
                let body = o.keys.sorted().map { "\(inner)\($0): \(render(o[$0]!, inner))" }.joined(separator: "\n")
                return indent.isEmpty ? body : "\n" + body
            case .array(let a) where !a.isEmpty:
                return "[" + a.map { render($0, indent) }.joined(separator: ", ") + "]"
            case .string(let s): return s
            default: return j.encoded
            }
        }
        return render(self, "")
    }
}
