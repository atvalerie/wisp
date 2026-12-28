import SwiftUI

/// Where a new session runs: a folder that already has sessions, or one typed in.
struct FolderSheet: View {
    let model: AppModel
    let link: CoreLink
    let folders: [(cwd: String, worker: String?)]
    @Environment(\.dismiss) private var dismiss
    @State private var path = ""

    private var places: [(cwd: String, worker: String?)] {
        var out = folders
        for extra in [link.startCwd] + link.folders where !extra.isEmpty && !out.contains(where: { $0.cwd == extra && $0.worker == nil }) {
            out.append((extra, nil))
        }
        return out
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack {
                        TextField("Path on \(link.core.name)", text: $path)
                            .font(Theme.mono)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.go)
                            .onSubmit(start)
                        Button("Start", action: start)
                            .disabled(path.trimmingCharacters(in: .whitespaces).isEmpty)
                            .foregroundStyle(Theme.accent)
                    }
                    .listRowBackground(Theme.surface)
                }
                Section("Folders") {
                    ForEach(places, id: \.cwd) { place in
                        Button {
                            begin(place.cwd, place.worker)
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(Names.folder(place.cwd)).font(Theme.body).foregroundStyle(Theme.text)
                                Text(Names.short(place.cwd, home: link.home) + (place.worker.map { "  on \($0)" } ?? ""))
                                    .font(Theme.caption)
                                    .foregroundStyle(Theme.textMute)
                                    .lineLimit(1)
                                    .truncationMode(.head)
                            }
                        }
                        .listRowBackground(Theme.surface)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg)
            .navigationTitle("New session")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear { if path.isEmpty { path = link.home.isEmpty ? "" : link.home + "/" } }
        }
    }

    private func start() {
        var p = path.trimmingCharacters(in: .whitespaces)
        if p.hasPrefix("~"), !link.home.isEmpty { p = link.home + p.dropFirst() }
        guard !p.isEmpty else { return }
        begin(p, nil)
    }

    private func begin(_ cwd: String, _ worker: String?) {
        dismiss()
        model.drawerOpen = false
        Task { await model.newSession(cwd: cwd, worker: worker) }
    }
}
