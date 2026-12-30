import SwiftUI

/// The open session: header, transcript, and the composer floating at the bottom.
struct ChatView: View {
    @Bindable var model: AppModel
    let link: CoreLink
    @State private var picker = false
    @State private var usage = false

    var body: some View {
        VStack(spacing: 0) {
            ChatHeader(model: model, link: link, picker: $picker, usage: $usage)
            if let id = link.open, let view = link.views[id] {
                SessionScreen(model: model, link: link, view: view)
                    .id(id)
            } else if link.open != nil {
                Spacer()
            } else {
                Welcome(model: model, link: link)
            }
        }
        .background(Theme.bg.ignoresSafeArea())
        .sheet(isPresented: $picker) {
            if let id = link.open, let view = link.views[id] {
                ModelSheet(link: link, session: id, transcript: view.transcript)
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
                    .presentationBackground(Theme.bg)
            }
        }
        .sheet(isPresented: $usage) {
            if let id = link.open, let view = link.views[id] {
                UsageSheet(link: link, transcript: view.transcript)
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
                    .presentationBackground(Theme.bg)
            }
        }
    }
}

private struct SessionScreen: View {
    let model: AppModel
    let link: CoreLink
    let view: SessionView

    var body: some View {
        let context = SessionContext(link: link, id: view.id, transcript: view.transcript)
        TranscriptList(view: view, context: context)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                BottomStack(link: link, context: context)
            }
    }
}

struct ChatHeader: View {
    let model: AppModel
    let link: CoreLink
    @Binding var picker: Bool
    @Binding var usage: Bool

    var body: some View {
        HStack(spacing: 4) {
            Button {
                withAnimation(.snappy) { model.drawerOpen = true }
            } label: {
                Image(systemName: "line.3.horizontal")
                    .font(.system(size: 19, weight: .medium))
                    .foregroundStyle(Theme.text)
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Sessions")
            Spacer(minLength: 0)
            title
            Spacer(minLength: 0)
            if let used {
                Button {
                    usage = true
                } label: {
                    UsageRing(used: used).frame(width: 44, height: 44)
                }
                .accessibilityLabel("Usage")
            }
            Button {
                if let cwd = currentCwd {
                    Task { await model.newSession(cwd: cwd.cwd, worker: cwd.worker) }
                } else {
                    model.open(nil)
                }
            } label: {
                Image(systemName: "square.and.pencil")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(Theme.text)
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("New session")
            .sensoryFeedback(.impact(weight: .light), trigger: link.open)
        }
        .padding(.horizontal, 6)
        .frame(height: 52)
        .overlay(alignment: .bottom) { ConnectionLine(link: link) }
    }

    /// The context used, in percent, else the most used window of the session's account.
    private var used: Double? {
        guard let id = link.open, let a = link.views[id]?.transcript.agent else { return nil }
        if let c = a.context, c.window > 0 { return Double(c.used) / Double(c.window) * 100 }
        return link.limits[a.profile]?.map(\.usedPercent).max()
    }

    private var info: SessionInfo? { link.sessions.first { $0.id == link.open } }

    private var currentCwd: (cwd: String, worker: String?)? {
        guard let info else { return nil }
        return (info.cwd, info.worker)
    }

    @ViewBuilder
    private var title: some View {
        if let id = link.open, let t = link.views[id]?.transcript {
            let agent = t.agent
            Button {
                picker = true
            } label: {
                VStack(spacing: 1) {
                    HStack(spacing: 4) {
                        if !provider(agent).isEmpty {
                            Text(provider(agent)).foregroundStyle(Theme.textDim)
                        }
                        Text(modelName(agent))
                            .foregroundStyle(Theme.text)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(Theme.textMute)
                    }
                    .font(Theme.title)
                    .lineLimit(1)
                    Text(t.title.isEmpty ? (info?.title ?? Names.folder(t.cwd)) : t.title)
                        .font(Theme.caption)
                        .foregroundStyle(Theme.textMute)
                        .lineLimit(1)
                }
                .frame(maxWidth: 240)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Model and mode")
        } else {
            Text(link.core.name)
                .font(Theme.title)
                .foregroundStyle(Theme.text)
        }
    }

    private func provider(_ a: AgentView?) -> String {
        let backend = a?.backend ?? info?.agents.first?.backend ?? "claude"
        let id = a?.profile ?? info?.agents.first?.profile ?? "default"
        return Names.provider(backend: backend, profile: link.profiles.first { $0.id == id })
    }

    private func modelName(_ a: AgentView?) -> String {
        guard let a else {
            if let m = info?.agents.first?.modelName ?? info?.agents.first?.model { return Names.model(m) }
            return ""
        }
        var name = a.modelName ?? a.model.map(Names.model) ?? ""
        if a.model == "default", let r = a.resolved { name = Names.model(r) }
        return name
    }
}

/// A hairline under the header that says how the connection is, in words only when it's not fine.
struct ConnectionLine: View {
    let link: CoreLink

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            if let text = text(context.date) {
                Text(text)
                    .font(Theme.caption)
                    .foregroundStyle(color)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Theme.surface, in: Capsule())
                    .offset(y: 22)
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut, value: link.state)
    }

    private var color: Color {
        if case .refused = link.state { return Theme.error }
        return Theme.textDim
    }

    private func text(_ now: Date) -> String? {
        switch link.state {
        case .connected: return nil
        case .connecting: return "Connecting"
        case .lost(let reason, let at):
            let s = Int(at.timeIntervalSince(now).rounded(.up))
            return s > 0 ? "\(reason). Retrying in \(s)s" : "Connecting"
        case .removed: return "\(link.core.name) removed this phone"
        case .refused(let reason): return reason.components(separatedBy: "\n").first ?? reason
        }
    }
}

/// Before any session is open: the place to start one.
private struct Welcome: View {
    let model: AppModel
    let link: CoreLink

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            WispMark(size: 54)
            Text("What should we work on?")
                .font(.system(size: 22, weight: .semibold))
                .foregroundStyle(Theme.text)
            Button {
                withAnimation(.snappy) { model.drawerOpen = true }
            } label: {
                Text("Pick a folder")
                    .font(Theme.body.weight(.medium))
                    .foregroundStyle(Theme.onAccent)
                    .padding(.horizontal, 22)
                    .frame(height: 46)
                    .background(Theme.accent, in: Capsule())
            }
            Spacer()
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }
}
