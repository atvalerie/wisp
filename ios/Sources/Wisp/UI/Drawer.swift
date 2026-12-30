import SwiftUI

/// The session list that slides in from the left: search, then each folder with its sessions,
/// the folder with the newest activity first. The computer it's connected to sits at the bottom.
struct Drawer: View {
    @Bindable var model: AppModel
    let link: CoreLink
    @State private var query = ""
    @State private var expanded: Set<String> = []
    @State private var settings = false
    @State private var newFolder = false
    @FocusState private var searching: Bool

    struct Folder: Identifiable {
        let cwd: String
        let worker: String?
        let sessions: [SessionInfo]
        var id: String { "\(worker ?? "")\n\(cwd)" }
        var newest: Double { sessions.map(\.updatedAt).max() ?? 0 }
    }

    private var folders: [Folder] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let shown = link.sessions.filter { s in
            !s.archived && (q.isEmpty || s.title.lowercased().contains(q) || s.cwd.lowercased().contains(q))
        }
        let groups = Dictionary(grouping: shown) { "\($0.worker ?? "")\n\($0.cwd)" }
        return groups.values.map { list in
            Folder(cwd: list[0].cwd, worker: list[0].worker, sessions: list.sorted { $0.updatedAt > $1.updatedAt })
        }
        .sorted { $0.newest > $1.newest }
    }

    var body: some View {
        let folders = folders
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(Theme.textMute)
                    TextField("Search", text: $query)
                        .font(Theme.body)
                        .foregroundStyle(Theme.text)
                        .tint(Theme.accent)
                        .focused($searching)
                        .submitLabel(.search)
                    if !query.isEmpty {
                        Button {
                            query = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.textMute)
                        }
                    }
                }
                .padding(.horizontal, 12)
                .frame(height: 42)
                .background(Theme.surface, in: Capsule())
                Button {
                    newFolder = true
                } label: {
                    Image(systemName: "folder.badge.plus")
                        .font(.system(size: 17))
                        .foregroundStyle(Theme.text)
                        .frame(width: 42, height: 42)
                }
                .accessibilityLabel("New session in a folder")
            }
            .padding(.horizontal, 14)
            .padding(.top, 8)
            .padding(.bottom, 6)

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 18, pinnedViews: []) {
                    if folders.isEmpty {
                        Text(query.isEmpty ? (link.connected ? "No sessions yet" : "Not connected") : "Nothing matches")
                            .font(Theme.small)
                            .foregroundStyle(Theme.textMute)
                            .frame(maxWidth: .infinity)
                            .padding(.top, 40)
                    }
                    ForEach(folders) { folder in
                        section(folder)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
            }
            .scrollDismissesKeyboard(.immediately)

            Divider().overlay(Theme.border.opacity(0.6))
            Button {
                settings = true
            } label: {
                HStack(spacing: 12) {
                    Text(String(link.core.name.prefix(1)).uppercased())
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.onAccent)
                        .frame(width: 34, height: 34)
                        .background(Theme.accent, in: Circle())
                    VStack(alignment: .leading, spacing: 1) {
                        Text(link.core.name).font(Theme.body.weight(.medium)).foregroundStyle(Theme.text).lineLimit(1)
                        Text(status).font(Theme.caption).foregroundStyle(Theme.textMute).lineLimit(1)
                    }
                    Spacer()
                    Image(systemName: "gearshape").foregroundStyle(Theme.textDim)
                }
                .padding(.horizontal, 16)
                .frame(height: 64)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .background(Theme.bg)
        .sheet(isPresented: $settings) {
            SettingsSheet(model: model)
                .presentationBackground(Theme.bg)
        }
        .sheet(isPresented: $newFolder) {
            FolderSheet(model: model, link: link, folders: folders.map { ($0.cwd, $0.worker) })
                .presentationDetents([.medium, .large])
                .presentationBackground(Theme.bg)
        }
    }

    private var status: String {
        switch link.state {
        case .connected: return "Connected"
        case .connecting: return "Connecting"
        case .lost(let reason, _): return reason
        case .removed: return "Removed this phone"
        case .refused: return "Refused"
        }
    }

    @ViewBuilder
    private func section(_ folder: Folder) -> some View {
        let open = expanded.contains(folder.id) || !query.isEmpty
        let shown = open ? folder.sessions : Array(folder.sessions.prefix(5))
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Image(systemName: folder.worker == nil ? "folder" : "desktopcomputer")
                    .font(.system(size: 12))
                Text(Names.folder(folder.cwd))
                    .font(Theme.caption.weight(.semibold))
                if let worker = folder.worker {
                    Text(worker).font(Theme.caption)
                }
                Spacer()
                Button {
                    guard model.tapping else { return }
                    model.drawerOpen = false
                    Task { await model.newSession(cwd: folder.cwd, worker: folder.worker) }
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 13, weight: .semibold))
                        .frame(width: 32, height: 28)
                }
                .accessibilityLabel("New session in \(Names.folder(folder.cwd))")
            }
            .foregroundStyle(Theme.textMute)
            .padding(.leading, 8)
            ForEach(shown) { s in
                row(s)
            }
            if folder.sessions.count > 5 && !open {
                Button("\(folder.sessions.count - 5) more") {
                    withAnimation(.snappy) { _ = expanded.insert(folder.id) }
                }
                .font(Theme.caption)
                .foregroundStyle(Theme.textDim)
                .padding(.leading, 12)
                .frame(height: 32)
            }
        }
    }

    private func row(_ s: SessionInfo) -> some View {
        let on = link.open == s.id
        return Button {
            guard model.tapping else { return }
            searching = false
            model.open(s.id)
            withAnimation(.snappy) { model.drawerOpen = false }
        } label: {
            HStack(spacing: 10) {
                if s.waiting {
                    Circle().fill(Theme.warn).frame(width: 7, height: 7)
                } else if s.running {
                    Circle().fill(Theme.accent).frame(width: 7, height: 7)
                        .modifier(Pulse())
                }
                Text(s.title.isEmpty ? "New session" : s.title)
                    .font(Theme.body)
                    .foregroundStyle(on ? Theme.text : Theme.text.opacity(0.92))
                    .lineLimit(1)
                Spacer(minLength: 6)
                Text(Duration.ago(ms: s.updatedAt))
                    .font(Theme.caption.monospacedDigit())
                    .foregroundStyle(Theme.textMute)
            }
            .padding(.horizontal, 12)
            .frame(height: 44)
            .background(on ? Theme.surface : .clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button("Archive", systemImage: "archivebox") {
                Task { await link.request(["type": "archive_session", "session": JSON(s.id), "archived": true]) }
            }
        }
    }
}

struct Pulse: ViewModifier {
    @State private var on = false

    func body(content: Content) -> some View {
        // The loop is scoped to the opacity: started with withAnimation, it would also carry any
        // layout change in the list, and rows would drift.
        content
            .opacity(on ? 0.35 : 1)
            .animation(.easeInOut(duration: 0.9).repeatForever(), value: on)
            .onAppear { on = true }
    }
}
