import SwiftUI
import UIKit

/// Pairing with a computer: scan the QR code `wisp invite` shows, paste a ticket, or compare a code.
struct PairView: View {
    let model: AppModel
    var done: (() -> Void)? = nil
    @State private var ticket = ""
    @State private var address = ""
    @State private var byCode = false
    @State private var scanning = false
    @State private var busy = false
    @State private var error: String?
    @State private var code: String?
    @State private var confirm: String?
    @State private var answer: CheckedContinuation<Bool, Never>?
    @State private var paired = 0

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                WispMark(size: 64)
                    .padding(.top, 56)
                VStack(spacing: 6) {
                    Text("Pair with your computer")
                        .font(.system(size: 24, weight: .semibold))
                        .foregroundStyle(Theme.text)
                    Text("Run wisp invite on it")
                        .font(Theme.small)
                        .foregroundStyle(Theme.textDim)
                }
                if let confirm {
                    confirmCard(confirm)
                } else if let code {
                    waitingCard(code)
                } else if busy {
                    ProgressView().tint(Theme.accent).padding(30)
                } else {
                    choices
                }
                if let error {
                    Text(error)
                        .font(Theme.small)
                        .foregroundStyle(Theme.error)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 8)
                }
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .background(Theme.bg.ignoresSafeArea())
        .scrollDismissesKeyboard(.interactively)
        .sheet(isPresented: $scanning) {
            QRScanner { text in
                scanning = false
                ticket = text
                Task { await pair() }
            }
            .ignoresSafeArea()
        }
        .sensoryFeedback(.success, trigger: paired)
        .sensoryFeedback(.error, trigger: error) { _, now in now != nil }
    }

    @ViewBuilder
    private var choices: some View {
        VStack(spacing: 12) {
            Big(title: "Scan QR code", icon: "qrcode.viewfinder", primary: true) { scanning = true }
            HStack(spacing: 8) {
                TextField("wisp1:...", text: $ticket)
                    .font(Theme.mono)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit { Task { await pair() } }
                    .padding(.horizontal, 14)
                    .frame(height: 50)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                Button {
                    if ticket.isEmpty, let pasted = UIPasteboard.general.string { ticket = pasted }
                    Task { await pair() }
                } label: {
                    Text(ticket.isEmpty ? "Paste" : "Pair")
                        .font(Theme.body.weight(.medium))
                        .foregroundStyle(Theme.text)
                        .padding(.horizontal, 16)
                        .frame(height: 50)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
            }
            if byCode {
                VStack(alignment: .leading, spacing: 8) {
                    TextField("Its key, or host:port", text: $address)
                        .font(Theme.mono)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .padding(.horizontal, 14)
                        .frame(height: 50)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    Text("The key is under Remote in its settings")
                        .font(Theme.caption)
                        .foregroundStyle(Theme.textMute)
                    Big(title: "Pair with a code", icon: "number", primary: false) { Task { await pairByCode() } }
                }
            } else {
                Button("Pair with a code instead") { withAnimation(.snappy) { byCode = true } }
                    .font(Theme.small)
                    .foregroundStyle(Theme.textDim)
                    .padding(.top, 6)
            }
            TextField("This phone's name", text: Binding(get: { model.deviceName }, set: { model.deviceName = $0 }))
                .font(Theme.small)
                .multilineTextAlignment(.center)
                .foregroundStyle(Theme.textDim)
                .padding(.top, 14)
        }
    }

    private func waitingCard(_ code: String) -> some View {
        VStack(spacing: 10) {
            Text(Pairing.grouped(code))
                .font(.system(size: 34, weight: .semibold, design: .monospaced))
                .foregroundStyle(Theme.text)
            Text("Approve this code on your computer")
                .font(Theme.small)
                .foregroundStyle(Theme.textDim)
            ProgressView().tint(Theme.accent).padding(.top, 4)
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }

    private func confirmCard(_ code: String) -> some View {
        VStack(spacing: 14) {
            Text(Pairing.grouped(code))
                .font(.system(size: 34, weight: .semibold, design: .monospaced))
                .foregroundStyle(Theme.text)
            Text("Is this the code your computer showed?")
                .font(Theme.small)
                .foregroundStyle(Theme.textDim)
            HStack(spacing: 10) {
                Big(title: "No", icon: "xmark", primary: false) { decide(false) }
                Big(title: "Yes", icon: "checkmark", primary: true) { decide(true) }
            }
        }
        .padding(20)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }

    private func decide(_ yes: Bool) {
        confirm = nil
        answer?.resume(returning: yes)
        answer = nil
    }

    private func pair() async {
        error = nil
        guard let t = Ticket.find(in: ticket) else {
            error = "That's not a wisp ticket. It starts with wisp1:"
            return
        }
        busy = true
        let result = await Dialer.pair(
            ticket: t, urls: [], coreKey: nil, name: model.deviceName, key: model.key, waiting: { _, _ in }, confirm: { _ in false })
        busy = false
        finish(result, named: t.addresses)
    }

    private func pairByCode() async {
        error = nil
        guard let at = Dialer.codeAddress(address) else {
            error = "Give its key, or an address like 192.168.1.20:7420"
            return
        }
        busy = true
        let result = await Dialer.pair(
            ticket: nil, urls: [at.url], coreKey: at.key, name: model.deviceName, key: model.key,
            waiting: { shown, _ in code = shown },
            confirm: { shown in
                await withCheckedContinuation { k in
                    code = nil
                    confirm = shown
                    answer = k
                }
            })
        busy = false
        code = nil
        finish(result, named: [at.url])
    }

    private func finish(_ result: PairResult, named: [String]) {
        switch result {
        case .refused(let why):
            error = why
        case .paired(let key, let addresses, _):
            let taken = model.cores.filter { $0.key != key }.map(\.name)
            let core = KnownCore(
                name: Dialer.coreName(named, taken: taken), key: key, addresses: addresses, added: Date().timeIntervalSince1970 * 1000)
            ticket = ""
            paired += 1
            model.keep(core)
            done?()
        }
    }
}

private struct Big: View {
    let title: String
    let icon: String
    let primary: Bool
    let tap: () -> Void

    var body: some View {
        Button(action: tap) {
            Label(title, systemImage: icon)
                .font(Theme.body.weight(.semibold))
                .foregroundStyle(primary ? Theme.onAccent : Theme.text)
                .frame(maxWidth: .infinity)
                .frame(height: 52)
                .background(primary ? Theme.accent : Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
    }
}
