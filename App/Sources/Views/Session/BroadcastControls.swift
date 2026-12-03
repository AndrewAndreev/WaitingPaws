#if os(iOS)
import SwiftUI
import WaitingPawsCore

// «Эфир в Telegram» on the iPhone (the owner's pick c, 2026-12-03, Design/telegram-stream-lab): the linked Mac streams,
// the iPhone shows it — an antenna button in the bar while it is on — and starts and stops it. Telegram gives a new
// stream key for every live stream, so the start sheet takes one pasted here; it goes to the Mac over the sealed link
// and is kept there, never on the iPhone.

extension AppModel {
    /// The linked Mac's live stream; nil without a Mac that streams (older ones, or its server not set up yet).
    var linkedBroadcast: SyncBroadcast? {
        #if DEBUG
        if let demo = Self.demoBroadcast { return demo }
        #endif
        return isLinkedToMac && !isViewOnly ? syncClient.state?.broadcast : nil
    }

    /// `server` and `key`: pasted here, nil for the Mac's saved ones.
    func startLinkedBroadcast(server: String?, key: String?) {
        syncClient.send(.startBroadcast(server: server, key: key))
    }

    func stopLinkedBroadcast() {
        syncClient.send(.stopBroadcast)
    }

    #if DEBUG
    /// `--demo-broadcast live|retrying|failed|off`: the linked Mac's stream in that state (with `--demo-mac-link`).
    static let demoBroadcast: SyncBroadcast? = {
        guard let raw = SetupDemo.argument(after: "--demo-broadcast"), let phase = SyncBroadcast.Phase(rawValue: raw) else {
            return nil
        }
        return SyncBroadcast(phase: phase, since: Date().addingTimeInterval(-(6 * 60 + 38)),
                             retryAt: phase == .retrying ? Date().addingTimeInterval(5) : nil, cameraTitle: "C302",
                             quality: "480p", sound: true,
                             problem: phase == .retrying ? String(localized: "The connection to Telegram broke off") : nil,
                             keyHint: "12••••St", keySavedAt: Date().addingTimeInterval(-4 * 60))
    }()
    #endif
}

enum LinkedBroadcastText {
    static func title(_ broadcast: SyncBroadcast, at date: Date = .now) -> String {
        switch broadcast.phase {
        case .off: return String(localized: "Live stream is off")
        case .connecting: return String(localized: "Connecting to Telegram…")
        case .live:
            return String(localized: "Live \(DurationText.clock(date.timeIntervalSince(broadcast.since ?? date)))")
        case .retrying: return String(localized: "Connection lost — retrying…")
        case .failed: return String(localized: "Telegram refused the stream")
        }
    }

    static func details(_ broadcast: SyncBroadcast) -> String {
        [broadcast.cameraTitle, broadcast.quality,
         broadcast.sound ? String(localized: "with sound") : String(localized: "no sound")]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    static func tint(_ phase: SyncBroadcast.Phase) -> Color {
        switch phase {
        case .live: return Theme.accent
        case .connecting, .off: return .white.opacity(0.7)
        case .retrying: return Theme.warning
        case .failed: return Theme.danger
        }
    }
}

/// The antenna in the bar while the Mac streams (or after Telegram refused): what goes on, and «Остановить эфир».
struct BroadcastBarButton: View {
    @Environment(AppModel.self) private var model
    let broadcast: SyncBroadcast

    var body: some View {
        Menu {
            Section {
                Text(verbatim: LinkedBroadcastText.title(broadcast))
                Text(verbatim: broadcast.phase == .live || broadcast.phase == .connecting
                     ? String(localized: "The \(model.linkedHostKind) streams: \(LinkedBroadcastText.details(broadcast))")
                     : broadcast.problem ?? "")
            }
            if broadcast.isOn {
                Button("Stop Live Stream", systemImage: "stop.fill", role: .destructive) { model.stopLinkedBroadcast() }
            } else {
                Button("Start Again…", systemImage: "play.fill") { model.showsBroadcastStart = true }
            }
        } label: {
            Image(systemName: "antenna.radiowaves.left.and.right")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(LinkedBroadcastText.tint(broadcast.phase))
                .frame(width: 36, height: 36)
                .background(Theme.control, in: Circle())
                .overlay(alignment: .topTrailing) {
                    Circle().fill(LinkedBroadcastText.tint(broadcast.phase)).frame(width: 8, height: 8)
                        .overlay(Circle().stroke(.black, lineWidth: 1.5))
                        .offset(x: -3, y: 3)
                }
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .accessibilityLabel("Live Stream to Telegram")
        .accessibilityValue(Text(verbatim: LinkedBroadcastText.title(broadcast)))
        .accessibilityShowsLargeContentViewer {
            Label("Live Stream to Telegram", systemImage: "antenna.radiowaves.left.and.right")
        }
    }
}

/// The menu items for the camera's menu and •••: start (a sheet for the key) or stop.
struct BroadcastMenuItems: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let broadcast = model.linkedBroadcast {
            if broadcast.isOn {
                Button("Stop Live Stream", systemImage: "stop.fill", role: .destructive) { model.stopLinkedBroadcast() }
            } else {
                Button("Live Stream to Telegram…", systemImage: "antenna.radiowaves.left.and.right") {
                    model.showsBroadcastStart = true
                }
            }
        }
    }
}

/// «Начать эфир» on the iPhone: the Mac's camera goes on the air with the key pasted here (or the Mac's saved one).
struct BroadcastStartSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var pasted: BroadcastAddress.Paste?
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            Form {
                if let broadcast = model.linkedBroadcast {
                    Section {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: LinkedBroadcastText.details(broadcast)).font(.headline)
                                Text("The \(model.linkedHostKind) re-encodes the camera and streams it to your Telegram channel.")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        } icon: {
                            Image(systemName: "antenna.radiowaves.left.and.right").foregroundStyle(Theme.accent)
                        }
                    }
                    Section {
                        if let key = pasted?.key {
                            LabeledContent("New Key", value: BroadcastAddress.fingerprint(key))
                        } else if let hint = broadcast.keyHint {
                            LabeledContent("Key on the \(model.linkedHostKind)", value: keyLine(hint, broadcast.keySavedAt))
                        }
                        PasteButton(payloadType: String.self) { strings in
                            take(strings.first ?? "")
                        }
                        .labelStyle(.titleAndIcon)
                        if let problem {
                            Text(verbatim: problem).font(.footnote).foregroundStyle(Theme.danger)
                        }
                    } header: {
                        Text("Stream Key")
                    } footer: {
                        Text("Telegram gives a new key for every live stream. Start it in your channel: Live Stream → Start With…, copy the Stream Key and paste it here. The key is kept on the \(model.linkedHostKind) only.")
                    }
                    Section {
                        Button {
                            model.startLinkedBroadcast(server: pasted?.server, key: pasted?.key)
                            dismiss()
                        } label: {
                            Label("Start Stream", systemImage: "play.fill")
                                .font(.headline)
                                .foregroundStyle(.black.opacity(0.85))
                                .frame(maxWidth: .infinity, minHeight: 34)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(Theme.accent)
                        .disabled(pasted?.key == nil && broadcast.keyHint == nil)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                    } footer: {
                        Label("Telegram sees this video: its live streams aren’t end-to-end encrypted. Only the members of your private channel or group can watch.",
                              systemImage: "lock")
                    }
                } else {
                    Text("The \(model.linkedHostKind) doesn’t stream to Telegram yet: set it up in its Settings → Live Stream.")
                }
            }
            .navigationTitle("Live Stream to Telegram")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .presentationDetents([.large])
    }

    private func take(_ text: String) {
        let paste = BroadcastAddress.parse(text)
        switch paste.problem {
        case .some(.empty): problem = String(localized: "The clipboard is empty. Copy the stream key in Telegram.")
        case .some(.notAKey): problem = String(localized: "That isn’t a stream key. In Telegram, copy “Stream Key”.")
        case .some(.spaces): problem = String(localized: "The key has a space or a line break in it. Copy it again in Telegram.")
        case .some(.badServer): problem = String(localized: "The server URL has no server in it. Copy “Server URL” again in Telegram.")
        case .none:
            problem = paste.key == nil ? String(localized: "That’s the server URL. Copy the Stream Key too.") : nil
            pasted = paste
        }
    }

    private func keyLine(_ hint: String, _ savedAt: Date?) -> String {
        guard let savedAt else { return hint }
        let time = savedAt.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(WaitingPawsApp.locale))
        if Calendar.current.isDateInToday(savedAt) { return String(localized: "\(hint) · pasted at \(time)") }
        if Calendar.current.isDateInYesterday(savedAt) { return String(localized: "\(hint) · pasted yesterday at \(time)") }
        let day = savedAt.formatted(Date.FormatStyle().day().month().locale(WaitingPawsApp.locale))
        return String(localized: "\(hint) · pasted \(day) at \(time)")
    }
}
#endif
