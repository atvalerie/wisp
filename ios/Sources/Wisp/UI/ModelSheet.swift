import SwiftUI

/// The sheet under the title: who answers, which model and effort, the mode, and how much is left.
struct ModelSheet: View {
    let link: CoreLink
    let session: String
    let transcript: Transcript
    @State private var options: AgentOptions?
    @State private var more = false
    @State private var changed = 0

    private var agent: AgentView? { transcript.agent }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 26) {
                    if let options {
                        let accounts = options.profiles.filter(\.available)
                        if accounts.count > 1 { profiles(accounts) }
                        models(options)
                        efforts(options)
                        modes(options)
                    } else {
                        ProgressView().tint(Theme.textMute).frame(maxWidth: .infinity).padding(.top, 40)
                    }
                    usage
                }
                .padding(.horizontal, Theme.gutter)
                .padding(.vertical, 12)
            }
            .navigationTitle(Names.agent(agent?.backend ?? "claude"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bg, for: .navigationBar)
        }
        .sensoryFeedback(.selection, trigger: changed)
        .task {
            if let r = await link.request(["type": "agent_options", "session": JSON(session)]) { options = AgentOptions(r) }
            await link.request(["type": "refresh_limits"])
        }
    }

    private func configure(_ field: String, _ value: JSON) {
        changed += 1
        Task { await link.request(["type": "configure_agent", "session": JSON(session), field: value]) }
    }

    private func profiles(_ accounts: [Profile]) -> some View {
        Section(title: "Account") {
            ForEach(accounts) { p in
                Row(title: p.label ?? p.organization ?? p.id, detail: Names.agent(p.backend), on: (agent?.profile ?? "default") == p.id) {
                    configure("profile", JSON(p.id))
                }
            }
        }
    }

    @ViewBuilder
    private func models(_ options: AgentOptions) -> some View {
        let main = options.models.filter { !$0.overflow }
        let rest = options.models.filter(\.overflow)
        Section(title: "Model") {
            ForEach(more ? main + rest : main) { m in
                Row(title: m.name, detail: [m.description, m.note].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "  "), on: chosen(m)) {
                    configure("model", JSON(m.id))
                }
            }
            if !rest.isEmpty && !more {
                Button("More models") { withAnimation(.snappy) { more = true } }
                    .font(Theme.small)
                    .foregroundStyle(Theme.accent)
                    .padding(.vertical, 8)
            }
        }
    }

    private func chosen(_ m: ModelOption) -> Bool {
        guard let a = agent?.model else { return false }
        return m.id == a || m.resolved == a || m.id == agent?.resolved
    }

    @ViewBuilder
    private func efforts(_ options: AgentOptions) -> some View {
        let model = options.models.first(where: chosen)
        if let efforts = model?.efforts, !efforts.isEmpty {
            Section(title: "Effort") {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        Chip(text: "Default", on: agent?.effort == nil) { configure("effort", .null) }
                        ForEach(efforts, id: \.self) { e in
                            Chip(text: e.prefix(1).uppercased() + e.dropFirst(), on: agent?.effort == e) { configure("effort", JSON(e)) }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func modes(_ options: AgentOptions) -> some View {
        if !options.modes.isEmpty {
            Section(title: "Mode") {
                ForEach(options.modes) { m in
                    Row(title: m.name, detail: m.description, on: agent?.mode == m.id) { configure("mode", JSON(m.id)) }
                }
            }
        }
    }

    @ViewBuilder
    private var usage: some View {
        let windows = link.limits[agent?.profile ?? "default"] ?? []
        let context = agent?.context
        if !windows.isEmpty || (context?.window ?? 0) > 0 {
            Section(title: "Usage") {
                VStack(spacing: 14) {
                    if let context, context.window > 0 {
                        Meter(name: "Context", used: Double(context.used) / Double(context.window) * 100, resets: nil)
                    }
                    ForEach(windows) { w in
                        Meter(name: Limits.name(w.name), used: w.usedPercent, resets: w.resetsAt)
                    }
                }
                .padding(.vertical, 6)
            }
        }
    }
}

private struct Section<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(Theme.caption.weight(.semibold))
                .foregroundStyle(Theme.textMute)
                .padding(.bottom, 4)
            content
        }
    }
}

private struct Row: View {
    let title: String
    let detail: String
    let on: Bool
    let tap: () -> Void

    var body: some View {
        Button(action: tap) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(Theme.body).foregroundStyle(Theme.text)
                    if !detail.isEmpty {
                        Text(detail).font(Theme.caption).foregroundStyle(Theme.textDim).lineLimit(2)
                    }
                }
                Spacer(minLength: 8)
                if on {
                    Image(systemName: "checkmark").font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.accent)
                }
            }
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

private struct Chip: View {
    let text: String
    let on: Bool
    let tap: () -> Void

    var body: some View {
        Button(action: tap) {
            Text(text)
                .font(Theme.small.weight(on ? .semibold : .regular))
                .foregroundStyle(on ? Theme.onAccent : Theme.text)
                .padding(.horizontal, 14)
                .frame(height: 36)
                .background(on ? Theme.accent : Theme.surface, in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// A thin bar of how much of a window is used, coloured by how much is left.
struct Meter: View {
    let name: String
    let used: Double
    let resets: Double?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(name).font(Theme.small).foregroundStyle(Theme.text)
                Spacer()
                if let resets {
                    Text(Limits.reset(resets)).font(Theme.caption).foregroundStyle(Theme.textMute)
                }
                Text("\(Int(used.rounded()))%")
                    .font(Theme.small.monospacedDigit())
                    .foregroundStyle(Theme.textDim)
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Theme.surface)
                    Capsule().fill(color).frame(width: geo.size.width * min(1, max(0, used / 100)))
                }
            }
            .frame(height: 5)
        }
    }

    private var color: Color {
        used >= 90 ? Theme.error : used >= 70 ? Theme.warn : Theme.success
    }
}

enum Limits {
    /// As src/client/limits-cli.ts windowName.
    static func name(_ window: String) -> String {
        switch window {
        case "five_hour": return "5 hours"
        case "seven_day": return "7 days"
        default:
            if window.hasPrefix("seven_day_") { return "7 days " + window.dropFirst(10).capitalized }
            return window.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    /// When a window resets: the time today, else the weekday too.
    static func reset(_ ms: Double) -> String {
        let date = Date(timeIntervalSince1970: ms > 1e12 ? ms / 1000 : ms)
        let f = DateFormatter()
        f.dateFormat = Calendar.current.isDateInToday(date) ? "HH:mm" : "EEE HH:mm"
        return "resets \(f.string(from: date))"
    }
}
