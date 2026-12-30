import SwiftUI

/// The sheet under the title: the model, and rows that open its effort, the mode, the account and
/// the rest of the models. Usage has its own sheet, so nothing here moves when the options arrive.
struct ModelSheet: View {
    let link: CoreLink
    let session: String
    let transcript: Transcript
    @State private var options: AgentOptions?
    @State private var changed = 0

    enum Page: Hashable { case effort, mode, account, more }

    private var agent: AgentView? { transcript.agent }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if let options {
                        main(options)
                    } else {
                        ProgressView().tint(Theme.textMute).frame(maxWidth: .infinity).padding(.top, 40)
                    }
                }
                .padding(.horizontal, Theme.gutter)
                .padding(.vertical, 12)
            }
            .navigationTitle("Model")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bg, for: .navigationBar)
            .navigationDestination(for: Page.self) { page in
                if let options { OptionPage(link: link, page: page, options: options, agent: agent, configure: configure) }
            }
        }
        .sensoryFeedback(.selection, trigger: changed)
        .task {
            options = OptionsCache.kept[session]
            if let r = await link.request(["type": "agent_options", "session": JSON(session)]) {
                options = AgentOptions(r)
                OptionsCache.kept[session] = options
            }
        }
    }

    private func configure(_ field: String, _ value: JSON) {
        changed += 1
        Task { await link.request(["type": "configure_agent", "session": JSON(session), field: value]) }
    }

    @ViewBuilder
    private func main(_ options: AgentOptions) -> some View {
        let shown = options.models.filter { !$0.overflow || Pick.chosen($0, agent) }
        Card {
            ForEach(Array(shown.enumerated()), id: \.element.id) { i, m in
                if i > 0 { Rule() }
                Row(title: m.name, detail: Pick.detail(m), on: Pick.chosen(m, agent)) { configure("model", JSON(m.id)) }
            }
        }
        let model = options.models.first { Pick.chosen($0, agent) }
        if let efforts = model?.efforts, !efforts.isEmpty {
            PageRow(title: "Effort", value: agent?.effort.map(Pick.word) ?? "Default", page: .effort)
        }
        if !options.modes.isEmpty {
            PageRow(title: "Mode", value: options.modes.first { $0.id == agent?.mode }?.name ?? "", page: .mode)
        }
        let accounts = options.profiles.filter(\.available)
        if accounts.count > 1 {
            let on = accounts.first { $0.id == (agent?.profile ?? "default") }
            PageRow(title: "Account", value: on.map { Names.account(options.profiles, $0.id) } ?? "", page: .account)
        }
        if options.models.contains(where: \.overflow) {
            PageRow(title: "More models", value: "", page: .more)
        }
    }
}

/// One list behind a row of the model sheet. A choice goes back to the sheet.
private struct OptionPage: View {
    let link: CoreLink
    let page: ModelSheet.Page
    let options: AgentOptions
    let agent: AgentView?
    let configure: (String, JSON) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            Card {
                ForEach(Array(rows.enumerated()), id: \.offset) { i, r in
                    if i > 0 { Rule() }
                    Row(title: r.title, detail: r.detail, on: r.on) {
                        configure(r.field, r.value)
                        dismiss()
                    }
                    if !r.limits.isEmpty {
                        VStack(spacing: 12) {
                            ForEach(r.limits) { w in
                                Meter(name: Limits.name(w.name), used: w.usedPercent, resets: w.resetsAt)
                            }
                        }
                        .padding(.bottom, 14)
                    }
                }
            }
            .padding(.horizontal, Theme.gutter)
            .padding(.vertical, 12)
        }
        .task {
            if page == .account { await link.request(["type": "refresh_limits"]) }
        }
        .background(Theme.bg)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var title: String {
        switch page {
        case .effort: return "Effort"
        case .mode: return "Mode"
        case .account: return "Account"
        case .more: return "More models"
        }
    }

    private struct Item {
        let title: String
        let detail: String
        let on: Bool
        let field: String
        let value: JSON
        var limits: [LimitWindow] = []
    }

    private var rows: [Item] {
        switch page {
        case .effort:
            let efforts = options.models.first { Pick.chosen($0, agent) }?.efforts ?? []
            return [Item(title: "Default", detail: "", on: agent?.effort == nil, field: "effort", value: .null)]
                + efforts.map { Item(title: Pick.word($0), detail: "", on: agent?.effort == $0, field: "effort", value: JSON($0)) }
        case .mode:
            return options.modes.map { Item(title: $0.name, detail: $0.description, on: agent?.mode == $0.id, field: "mode", value: JSON($0.id)) }
        case .account:
            return options.profiles.filter(\.available).map { p in
                Item(title: Names.account(options.profiles, p.id), detail: Names.provider(backend: p.backend, profile: p),
                     on: (agent?.profile ?? "default") == p.id, field: "profile", value: JSON(p.id), limits: link.limits[p.id] ?? [])
            }
        case .more:
            return options.models.filter(\.overflow).map { m in
                Item(title: m.name, detail: Pick.detail(m), on: Pick.chosen(m, agent), field: "model", value: JSON(m.id))
            }
        }
    }
}

private enum Pick {
    static func chosen(_ m: ModelOption, _ agent: AgentView?) -> Bool {
        guard let a = agent?.model else { return false }
        return m.id == a || m.resolved == a || m.id == agent?.resolved
    }

    static func detail(_ m: ModelOption) -> String {
        [m.description, m.note].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "  ")
    }

    static func word(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }
}

/// The options last given for each session, shown at once while they're asked for again.
@MainActor
private enum OptionsCache {
    static var kept: [String: AgentOptions] = [:]
}

/// How much of the account's windows and the session's context is used, from the ring in the header.
struct UsageSheet: View {
    let link: CoreLink
    let transcript: Transcript

    var body: some View {
        let agent = transcript.agent
        let windows = link.limits[agent?.profile ?? "default"] ?? []
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if let context = agent?.context, context.window > 0 {
                        Card {
                            Meter(name: "Context", used: Double(context.used) / Double(context.window) * 100, resets: nil)
                                .padding(.vertical, 14)
                        }
                    }
                    if !windows.isEmpty {
                        Card {
                            ForEach(Array(windows.enumerated()), id: \.element.id) { i, w in
                                if i > 0 { Rule() }
                                Meter(name: Limits.name(w.name), used: w.usedPercent, resets: w.resetsAt)
                                    .padding(.vertical, 14)
                            }
                        }
                    }
                    if windows.isEmpty && (agent?.context?.window ?? 0) == 0 {
                        Text("No usage yet")
                            .font(Theme.small)
                            .foregroundStyle(Theme.textMute)
                            .padding(.top, 40)
                    }
                }
                .padding(.horizontal, Theme.gutter)
                .padding(.vertical, 12)
            }
            .navigationTitle("Usage")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bg, for: .navigationBar)
        }
        .task { await link.request(["type": "refresh_limits"]) }
    }
}

/// The ring in the header: how full the context is, else the most used window.
struct UsageRing: View {
    let used: Double

    var body: some View {
        ZStack {
            Circle().stroke(Theme.surface, lineWidth: 2.5)
            Circle()
                .trim(from: 0, to: min(1, max(0, used / 100)))
                .stroke(color, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Text("\(Int(used.rounded()))")
                .font(.system(size: 11, weight: .semibold).monospacedDigit())
                .foregroundStyle(Theme.textDim)
        }
        .frame(width: 28, height: 28)
    }

    private var color: Color {
        used >= 90 ? Theme.error : used >= 70 ? Theme.warn : Theme.accent
    }
}

private struct Card<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) { content }
            .padding(.horizontal, 16)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
    }
}

private struct Rule: View {
    var body: some View {
        Rectangle().fill(Theme.border.opacity(0.6)).frame(height: 0.5)
    }
}

/// A row that opens one of the sheet's pages, with what's chosen there.
private struct PageRow: View {
    let title: String
    let value: String
    let page: ModelSheet.Page

    var body: some View {
        NavigationLink(value: page) {
            HStack(spacing: 8) {
                Text(title).font(Theme.body).foregroundStyle(Theme.text)
                Spacer(minLength: 8)
                Text(value).font(Theme.body).foregroundStyle(Theme.textDim).lineLimit(1)
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.textMute)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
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
            .padding(.vertical, 12)
            .contentShape(Rectangle())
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
