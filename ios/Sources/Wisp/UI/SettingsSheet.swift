import SwiftUI

/// The computers this phone paired with, its name, and a way to pair another.
struct SettingsSheet: View {
    @Bindable var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var pairing = false
    @State private var forgetting: KnownCore?

    var body: some View {
        NavigationStack {
            List {
                Section("Computers") {
                    ForEach(model.cores) { core in
                        Button {
                            model.select(core)
                            dismiss()
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(core.name).font(Theme.body).foregroundStyle(Theme.text)
                                    Text(String(core.key.prefix(16))).font(Theme.caption.monospaced()).foregroundStyle(Theme.textMute)
                                }
                                Spacer()
                                if model.core?.key == core.key {
                                    Image(systemName: "checkmark").foregroundStyle(Theme.accent)
                                }
                            }
                        }
                        .swipeActions {
                            Button("Forget", role: .destructive) { forgetting = core }
                        }
                        .listRowBackground(Theme.surface)
                    }
                    Button {
                        pairing = true
                    } label: {
                        Label("Pair another computer", systemImage: "plus")
                            .foregroundStyle(Theme.accent)
                    }
                    .listRowBackground(Theme.surface)
                }
                Section("This phone") {
                    TextField("Name", text: $model.deviceName)
                        .listRowBackground(Theme.surface)
                    LabeledContent("Device", value: String(Pairing.deviceId(model.key.publicKey.rawRepresentation).prefix(12)))
                        .font(Theme.small)
                        .listRowBackground(Theme.surface)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.foregroundStyle(Theme.accent) }
            }
            .sheet(isPresented: $pairing) {
                PairView(model: model) { pairing = false }
                    .presentationBackground(Theme.bg)
            }
            .confirmationDialog(
                "Forget \(forgetting?.name ?? "")?", isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }),
                titleVisibility: .visible
            ) {
                Button("Forget", role: .destructive) {
                    if let core = forgetting { Task { await model.forget(core) } }
                    forgetting = nil
                }
            } message: {
                Text("It forgets this phone too. Pair again to come back.")
            }
        }
    }
}
