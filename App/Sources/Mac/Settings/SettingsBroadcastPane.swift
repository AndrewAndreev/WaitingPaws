#if os(macOS)
import SwiftUI
import WaitingPawsCore

/// Settings → «Эфир» (the owner's pick F1, Design/telegram-stream-lab): the stream's state and its button on top, then
/// where it goes (Telegram's server and key, with the three steps to find them), then the picture and the sound, and
/// one line on privacy at the end. No overlays (the owner's pick O1) and no start with the training (B, not D).
struct SettingsBroadcastPane: View {
    @Environment(AppModel.self) private var model
    @State private var serverProblem: String?
    @State private var keyProblem: String?

    var body: some View {
        @Bindable var broadcast = model.broadcast
        SettingsPaneHeader(pane: .broadcast,
                           text: String(localized: "The camera goes into a live stream of your private Telegram channel or group: the trainer and the family watch it in Telegram."))
        Section {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                LabeledContent {
                    mainButton(broadcast)
                } label: {
                    HStack(spacing: 6) {
                        if broadcast.phase == .live { StatusDot(color: MacPalette.pink) }
                        Text(verbatim: broadcast.phase == .off ? String(localized: "Not on the air")
                                                               : BroadcastText.phaseTitle(broadcast, at: context.date))
                            .monospacedDigit()
                    }
                    Text(verbatim: statusLine(broadcast))
                }
            }
        } footer: {
            if !broadcast.isOn, let problem = broadcast.startProblem, broadcast.hasServer && broadcast.hasKey {
                Label(problem, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.secondary)
            }
        }

        Section {
            LabeledContent {
                HStack(spacing: 8) {
                    TextField("Server URL", text: $broadcast.server, prompt: Text(verbatim: "rtmps://dc1-1.rtmp.t.me/s/"))
                        .labelsHidden()
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: 260)
                        .onSubmit { normalizeServer(broadcast) }
                    Button("Paste", systemImage: "doc.on.clipboard") { pasteServer(broadcast) }
                }
            } label: {
                Text("Server URL")
                if let serverProblem { Text(verbatim: serverProblem).foregroundStyle(MacPalette.red) }
            }
            LabeledContent {
                HStack(spacing: 8) {
                    Button("Paste", systemImage: "doc.on.clipboard") { pasteKey(broadcast) }
                    if broadcast.hasKey {
                        Button("Remove", role: .destructive) { broadcast.removeKey() }
                            .disabled(broadcast.isOn)
                    }
                }
            } label: {
                Text("Stream Key")
                Text(verbatim: broadcast.keyHint.map { BroadcastText.keyLine(hint: $0, savedAt: broadcast.keySavedAt) }
                               ?? String(localized: "Not pasted yet"))
                    .monospacedDigit()
                if let keyProblem { Text(verbatim: keyProblem).foregroundStyle(MacPalette.red) }
            }
        } header: {
            Text("Telegram Live Stream")
        } footer: {
            Text("The key is kept in this Mac’s keychain; only its first and last characters are shown. Anyone with it can stream into your channel, so don’t share it. Telegram gives a new key for every live stream: paste it at each start, here or under the LIVE button.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }

        Section("Where to Find the URL and Key") {
            VStack(alignment: .leading, spacing: 6) {
                step(1, "In Telegram, open your private channel or group, tap its name, then Live Stream → Start With…")
                step(2, "Copy the Server URL and paste it above (once: it stays the same for the channel).")
                step(3, "Start the live stream in Telegram, copy its Stream Key and paste it here or under the LIVE button, then press Start Stream.")
            }
            .padding(.vertical, 2)
        }

        Section {
            Picker(selection: $broadcast.camera) {
                Text("The One on Screen").tag(BroadcastCamera.shown)
                Text(verbatim: model.settings.cameraDisplayName.isEmpty ? String(localized: "Camera 1")
                                                                        : model.settings.cameraDisplayName)
                    .tag(BroadcastCamera.first)
                if model.settings.hasSecondCamera {
                    Text(verbatim: model.settings.secondCameraDisplayName).tag(BroadcastCamera.second)
                }
            } label: {
                Text("Camera")
                Text("“The one on screen” switches with the window, like the recording.")
            }
            Picker(selection: $broadcast.quality) {
                ForEach(BroadcastQuality.allCases) { Text(verbatim: $0.rawValue).tag($0) }
            } label: {
                Text("Quality")
                Text("480p: about 0.45 GB of upload an hour; 720p: about 0.8 GB.")
            }
            .pickerStyle(.segmented)
            .fixedSize()
            Toggle(isOn: $broadcast.cameraSound) {
                Text("Camera Sound")
                Text("Viewers hear what happens at home.")
            }
        } header: {
            Text("Picture and Sound")
        } footer: {
            Label("Telegram sees this video: its live streams aren’t end-to-end encrypted. Only the members of your private channel or group can watch.",
                  systemImage: "lock")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    // MARK: -

    @ViewBuilder
    private func mainButton(_ broadcast: BroadcastController) -> some View {
        if broadcast.isOn {
            Button("Stop Stream", systemImage: "stop.fill", role: .destructive) { broadcast.stop() }
        } else {
            Button(broadcast.phase == .failed ? "Start Again" : "Start Stream", systemImage: "play.fill") { broadcast.start() }
                .buttonStyle(.borderedProminent)
                .tint(MacPalette.pinkDeep)
                .disabled(broadcast.startProblem != nil)
                .help(broadcast.startProblem ?? "")
        }
    }

    private func statusLine(_ broadcast: BroadcastController) -> String {
        switch broadcast.phase {
        case .off:
            if !broadcast.hasServer || !broadcast.hasKey { return String(localized: "Paste the server URL and the key from Telegram") }
            let camera = broadcast.sourceProvider?(broadcast.camera)?.title ?? ""
            return BroadcastText.details(camera: camera, quality: broadcast.quality.rawValue, sound: broadcast.cameraSound)
        case .connecting, .live:
            var line = BroadcastText.details(camera: broadcast.cameraTitle, quality: broadcast.quality.rawValue,
                                             sound: broadcast.cameraSound)
            if broadcast.phase == .live { line += " · " + BroadcastText.rate(broadcast.rate) }
            return line
        case .retrying, .failed:
            return broadcast.problem ?? ""
        }
    }

    private func step(_ number: Int, _ text: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: "\(number)")
                .font(.system(size: 11, weight: .semibold).monospacedDigit())
                .foregroundStyle(.white)
                .frame(width: 18, height: 18)
                .background(Circle().fill(MacPalette.pinkDeep))
            Text(text).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func pasteServer(_ broadcast: BroadcastController) {
        let paste = BroadcastAddress.parse(Pasteboard.string ?? "")
        if let problem = paste.problem {
            serverProblem = BroadcastText.pasteProblem(problem)
        } else if paste.server == nil {
            serverProblem = String(localized: "That’s a key, not the server URL. It went into the key’s row.")
            if let key = paste.key { broadcast.setKey(key) }
        } else {
            serverProblem = nil
            broadcast.paste(Pasteboard.string ?? "")
        }
    }

    private func pasteKey(_ broadcast: BroadcastController) {
        if let problem = broadcast.paste(Pasteboard.string ?? "") {
            keyProblem = BroadcastText.pasteProblem(problem)
        } else {
            keyProblem = nil
        }
    }

    private func normalizeServer(_ broadcast: BroadcastController) {
        let text = broadcast.server.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { serverProblem = nil; return }
        let paste = BroadcastAddress.parse(text)
        if let server = paste.server {
            broadcast.server = server
            if let key = paste.key { broadcast.setKey(key) }
            serverProblem = nil
        } else {
            serverProblem = String(localized: "The server URL starts with rtmps://")
        }
    }
}
#endif
