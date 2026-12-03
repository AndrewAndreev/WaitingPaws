#if os(macOS)
import SwiftUI
import WaitingPawsCore

// «Эфир в Telegram» in the header (the owner's picks, 2026-12-03, Design/telegram-stream-lab B + I2): a segment of the
// recording's capsule, «● REC | ЭФИР | Звук». Off it is the antenna alone; on, a short word like «● REC», so the header
// doesn't move every minute: the time, the traffic and «Остановить эфир» are in its popover. It shows once Telegram's
// server is saved (Settings → Эфир); the stream key, new for every Telegram stream, is pasted in the popover.

extension HeaderLook {
    static var airWord: String { String(localized: "LIVE|broadcast segment") }
    /// «● ЭФИР» on the air, or with a spinner or a warning before it.
    static var airSegment: CGFloat { 14 + 10 + 5 + width(airWord, font: recFont) + 14 }
}

/// The segment's look, for the header's widths (`PanelButtons`).
enum BroadcastLook: Equatable {
    case off, on
}

extension BroadcastController {
    /// The segment in the header: none until the server is saved (or while something is going on).
    var headerLook: BroadcastLook? {
        if isOn || phase == .failed { return .on }
        return hasServer ? .off : nil
    }
}

/// The segment and its popover.
struct BroadcastSegment: View {
    @Environment(AppModel.self) private var model
    @State private var showsPopover = false

    var body: some View {
        let broadcast = model.broadcast
        Button { showsPopover.toggle() } label: {
            label(broadcast)
        }
        .buttonStyle(HeaderSegmentStyle(isOn: showsPopover))
        .help(help(broadcast))
        .popover(isPresented: $showsPopover, arrowEdge: .bottom) {
            BroadcastPopover(close: { showsPopover = false })
                .environment(model)
        }
        .task {
            #if DEBUG
            guard CommandLine.arguments.contains("--demo-broadcast-popover") else { return }
            try? await Task.sleep(for: .seconds(1.5))
            showsPopover = true
            #endif
        }
    }

    @ViewBuilder
    private func label(_ broadcast: BroadcastController) -> some View {
        if broadcast.headerLook == .on {
            HStack(spacing: 5) {
                Group {
                    switch broadcast.phase {
                    case .live: Circle().fill(MacPalette.pink).frame(width: 7, height: 7)
                    case .connecting: ProgressView().controlSize(.mini).scaleEffect(0.8)
                    case .retrying: Image(systemName: "arrow.clockwise").font(.system(size: 10, weight: .bold))
                    case .failed, .off: Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 10, weight: .bold))
                    }
                }
                .frame(width: 10, height: 10)
                Text(verbatim: HeaderLook.airWord).font(.system(size: 10, weight: .bold))
            }
            .foregroundStyle(tint(broadcast.phase))
            .frame(width: HeaderLook.airSegment, height: HeaderLook.height)
            .contentShape(Rectangle())
            .accessibilityLabel("Live Stream to Telegram")
            .accessibilityValue(Text(verbatim: BroadcastText.phaseTitle(broadcast)))
        } else {
            HeaderSegmentLabel(title: String(localized: "Live Stream"), systemImage: "antenna.radiowaves.left.and.right",
                               showsWord: false, tint: nil)
        }
    }

    private func tint(_ phase: BroadcastController.Phase) -> Color {
        switch phase {
        case .live: return MacPalette.pink
        case .connecting, .off: return .white.opacity(0.6)
        case .retrying: return MacPalette.orange
        case .failed: return MacPalette.red
        }
    }

    private func help(_ broadcast: BroadcastController) -> String {
        switch broadcast.phase {
        case .off: return String(localized: "Live stream to Telegram")
        default: return BroadcastText.phaseTitle(broadcast)
        }
    }
}

/// What the popover says, in one place (also for VoiceOver and the tip).
enum BroadcastText {
    @MainActor
    static func phaseTitle(_ broadcast: BroadcastController, at date: Date = .now) -> String {
        switch broadcast.phase {
        case .off: return String(localized: "Live stream is off")
        case .connecting: return String(localized: "Connecting to Telegram…")
        case .live:
            let since = broadcast.onAirSince ?? date
            return String(localized: "Live \(DurationText.clock(date.timeIntervalSince(since)))")
        case .retrying:
            let seconds = max(0, Int((broadcast.retryAt ?? date).timeIntervalSince(date).rounded(.up)))
            return seconds > 0 ? String(localized: "Connection lost — retrying in \(seconds) s")
                               : String(localized: "Connection lost — retrying…")
        case .failed: return String(localized: "Telegram refused the stream")
        }
    }

    /// «C302 · 480p · со звуком».
    static func details(camera: String, quality: String, sound: Bool) -> String {
        [camera, quality, sound ? String(localized: "with sound") : String(localized: "no sound")]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// «12••••St · вставлен в 18:47» (today), «… вчера в 18:47», «… 2 дек. в 18:47».
    static func keyLine(hint: String, savedAt: Date?) -> String {
        guard let savedAt else { return hint }
        let time = savedAt.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(WaitingPawsApp.locale))
        let calendar = Calendar.current
        if calendar.isDateInToday(savedAt) { return String(localized: "\(hint) · pasted at \(time)") }
        if calendar.isDateInYesterday(savedAt) { return String(localized: "\(hint) · pasted yesterday at \(time)") }
        let day = savedAt.formatted(Date.FormatStyle().day().month().locale(WaitingPawsApp.locale))
        return String(localized: "\(hint) · pasted \(day) at \(time)")
    }

    static func pasteProblem(_ problem: BroadcastAddress.Problem) -> String {
        switch problem {
        case .empty: return String(localized: "The clipboard is empty. Copy the stream key in Telegram.")
        case .notAKey: return String(localized: "That isn’t a stream key. In Telegram, copy “Stream Key”.")
        case .spaces: return String(localized: "The key has a space or a line break in it. Copy it again in Telegram.")
        case .badServer: return String(localized: "The server URL has no server in it. Copy “Server URL” again in Telegram.")
        }
    }

    static func megabytes(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }

    static func rate(_ kbit: Int) -> String {
        String(localized: "\((Double(kbit) / 1000).formatted(.number.precision(.fractionLength(1)))) Mbit/s")
    }
}

/// The popover under the segment: what goes on and the one thing to do next.
struct BroadcastPopover: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openSettings) private var openSettings
    var close: () -> Void
    @State private var pasteProblem: String?

    var body: some View {
        let broadcast = model.broadcast
        VStack(alignment: .leading, spacing: 12) {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                header(broadcast, at: context.date)
            }
            switch broadcast.phase {
            case .off, .failed:
                keyBlock(broadcast)
            case .live:
                facts([(String(localized: "Stream"), BroadcastText.rate(broadcast.rate)),
                       (String(localized: "Sent"), BroadcastText.megabytes(broadcast.sent)),
                       (String(localized: "Key"), broadcast.keyHint ?? "—")]
                      + (broadcast.reconnects > 0 ? [(String(localized: "Reconnects"), "\(broadcast.reconnects)")] : []))
                note("Not seeing it in Telegram? The live stream must be started in the channel, and the key must be from that stream: Telegram gives a new one every time.")
                HStack {
                    Button("Paste New Key", systemImage: "doc.on.clipboard") {
                        pasteProblem = broadcast.pasteWhileOn(Pasteboard.string ?? "").map(BroadcastText.pasteProblem)
                    }
                    .help("The stream goes on at once under the key copied in Telegram")
                    if let pasteProblem {
                        Text(verbatim: pasteProblem).font(.caption).foregroundStyle(MacPalette.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            case .retrying:
                if let since = broadcast.onAirSince {
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        facts([(String(localized: "On the air for"), DurationText.clock(context.date.timeIntervalSince(since)))])
                    }
                }
            case .connecting:
                EmptyView()
            }
            buttons(broadcast)
        }
        .padding(16)
        .frame(width: 340, alignment: .leading)
        // Solid, as the update's popover: through the glass the panel's pink showed under the text.
        .presentationBackground(Color(nsColor: .windowBackgroundColor))
    }

    // MARK: Parts

    private func header(_ broadcast: BroadcastController, at date: Date) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Group {
                switch broadcast.phase {
                case .off: Image(systemName: "antenna.radiowaves.left.and.right").foregroundStyle(.secondary)
                case .connecting: ProgressView().controlSize(.small)
                case .live: Circle().fill(MacPalette.pink).frame(width: 10, height: 10)
                case .retrying: Image(systemName: "arrow.clockwise").foregroundStyle(MacPalette.orange)
                case .failed: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(MacPalette.red)
                }
            }
            .font(.system(size: 16, weight: .semibold))
            .frame(width: 20, height: 20)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: broadcast.phase == .off ? String(localized: "Live Stream to Telegram")
                                                       : BroadcastText.phaseTitle(broadcast, at: date))
                    .font(.system(size: 14, weight: .semibold))
                    .monospacedDigit()
                Text(verbatim: subtitle(broadcast))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func subtitle(_ broadcast: BroadcastController) -> String {
        switch broadcast.phase {
        case .off:
            let camera = broadcast.sourceProvider?(broadcast.camera)?.title ?? ""
            return BroadcastText.details(camera: camera, quality: broadcast.quality.rawValue, sound: broadcast.cameraSound)
        case .connecting:
            return String(localized: "Usually takes 2–5 seconds")
        case .live:
            return BroadcastText.details(camera: broadcast.cameraTitle, quality: broadcast.quality.rawValue,
                                         sound: broadcast.cameraSound)
        case .retrying, .failed:
            return broadcast.problem ?? ""
        }
    }

    /// The key for this stream: its first and last characters and when it was pasted, «Вставить» for a new one.
    private func keyBlock(_ broadcast: BroadcastController) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Stream Key").font(.system(size: 13, weight: .medium))
                    Text(verbatim: broadcast.keyHint.map { BroadcastText.keyLine(hint: $0, savedAt: broadcast.keySavedAt) }
                                   ?? String(localized: "Not pasted yet"))
                        .font(.callout.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Button("Paste", systemImage: "doc.on.clipboard") { paste(broadcast) }
                    .help("Paste the stream key (or the server URL and the key) copied in Telegram")
            }
            if let pasteProblem {
                Text(verbatim: pasteProblem)
                    .font(.caption)
                    .foregroundStyle(MacPalette.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
            note("Telegram gives a new key for every live stream. Start it in your channel: Live Stream → Start With…, and paste its key here.")
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(.quaternary.opacity(0.5)))
    }

    private func facts(_ rows: [(String, String)]) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 4) {
            ForEach(rows, id: \.0) { row in
                GridRow {
                    Text(verbatim: row.0).foregroundStyle(.secondary)
                    Text(verbatim: row.1).monospacedDigit()
                }
            }
        }
        .font(.callout)
    }

    private func note(_ text: LocalizedStringKey) -> some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private func buttons(_ broadcast: BroadcastController) -> some View {
        HStack(spacing: 8) {
            switch broadcast.phase {
            case .off, .failed:
                settingsButton
                Spacer()
                Button(broadcast.phase == .failed ? "Start Again" : "Start Stream", systemImage: "play.fill") {
                    broadcast.start()
                }
                .buttonStyle(.borderedProminent)
                .tint(MacPalette.pinkDeep)
                .keyboardShortcut(.defaultAction)
                .disabled(broadcast.startProblem != nil)
                .help(broadcast.startProblem ?? String(localized: "The camera goes on the air in your Telegram channel"))
            case .connecting:
                Spacer()
                Button("Cancel") { broadcast.stop() }
            case .live:
                settingsButton
                Spacer()
                Button("Stop Stream", systemImage: "stop.fill", role: .destructive) { broadcast.stop() }
            case .retrying:
                Button("Stop Stream", systemImage: "stop.fill", role: .destructive) { broadcast.stop() }
                Spacer()
                Button("Retry Now") { broadcast.retryNow() }
                    .keyboardShortcut(.defaultAction)
            }
        }
        if broadcast.phase == .off || broadcast.phase == .failed, let problem = broadcast.startProblem, broadcast.hasKey {
            Text(verbatim: problem).font(.caption).foregroundStyle(MacPalette.orange)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var settingsButton: some View {
        Button("Settings…") {
            model.settingsPaneRequest = .broadcast
            close()
            openSettings()
        }
        .buttonStyle(.link)
    }

    private func paste(_ broadcast: BroadcastController) {
        if let problem = broadcast.paste(Pasteboard.string ?? "") {
            pasteProblem = BroadcastText.pasteProblem(problem)
        } else {
            pasteProblem = nil
        }
    }
}
#endif
