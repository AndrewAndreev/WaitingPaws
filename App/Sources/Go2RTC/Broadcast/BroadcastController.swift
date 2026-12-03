#if os(macOS)
import Foundation
import Observation
import WaitingPawsCore

/// The picture's size and bitrate on the air. Measured (2026-12-03, C302): 480p ≈ 0.9 Mbit/s, 0.43 GB an hour;
/// 720p ≈ 1.8 Mbit/s, 0.8 GB an hour; either 7–11 % of one core.
enum BroadcastQuality: String, CaseIterable, Identifiable {
    case p480 = "480p", p720 = "720p"
    var id: String { rawValue }
    var size: (width: Int, height: Int) { self == .p480 ? (854, 480) : (1280, 720) }
    var bitrate: Int { self == .p480 ? 900_000 : 1_800_000 }
}

/// Which camera goes on the air: the one on screen (as the recording: «то, что на экране»), or always one of the two.
enum BroadcastCamera: String, CaseIterable, Identifiable {
    case shown, first, second
    var id: String { rawValue }
}

/// «Эфир в Telegram» (the owner's picks, 2026-12-03, Design/telegram-stream-lab: a button in the header, «ЭФИР» in the
/// recording's capsule, no overlays, its own Settings pane, the iPhone starts and stops it): the camera, re-encoded on
/// this Mac, goes by RTMPS into a live stream of the user's private Telegram channel or group. Telegram's server and
/// stream key are the user's own (Telegram gives a new key for every live stream, so the key is pasted at each start);
/// the key is kept in the keychain and never shown or logged whole.
///
/// Telegram takes a stream under any key the same way (2026-12-03 probe: the same answers and acknowledgements for a
/// random key as for the right one), so the app can't tell a stream nobody sees: it shows the key's first and last
/// characters to compare with Telegram's, and when it was pasted.
@MainActor @Observable
final class BroadcastController {
    enum Phase: Equatable {
        case off, connecting, live, retrying
        /// The server refused the stream; `problem` says why.
        case failed
    }

    // MARK: Settings

    /// «rtmps://dc4-1.rtmp.t.me/s/»: Telegram keeps it for a channel, so it is pasted once (in Settings or at a start).
    var server: String { didSet { Self.defaults.set(server, forKey: Key.server) } }
    var quality: BroadcastQuality {
        didSet {
            Self.defaults.set(quality.rawValue, forKey: Key.quality)
            if quality != oldValue, isOn { restart() }
        }
    }
    var camera: BroadcastCamera {
        didSet {
            Self.defaults.set(camera.rawValue, forKey: Key.camera)
            sourceChanged()
        }
    }
    var cameraSound: Bool {
        didSet {
            Self.defaults.set(cameraSound, forKey: Key.sound)
            engine?.setCameraSound(cameraSound)
        }
    }
    /// The saved key's `BroadcastAddress.fingerprint`, nil without one.
    private(set) var keyHint: String?
    /// When the key was pasted.
    private(set) var keySavedAt: Date?

    // MARK: State

    private(set) var phase: Phase = .off
    /// On the air since: the first connection of this stream (reconnects don't reset it).
    private(set) var onAirSince: Date?
    private(set) var retryAt: Date?
    /// What went wrong last (retrying, failed).
    private(set) var problem: String?
    /// kbit/s over the last couple of seconds, and the bytes sent in this stream.
    private(set) var rate = 0
    private(set) var sent: Int64 = 0
    /// Reconnects in this stream.
    private(set) var reconnects = 0
    /// The camera on the air («C302»).
    private(set) var cameraTitle = ""

    /// The camera streams this app can put on the air: nil while go2rtc doesn't run here (own server) or no camera is
    /// set up. `camera` picks one; the title is the camera's name.
    @ObservationIgnored var sourceProvider: ((BroadcastCamera) -> (stream: String, title: String)?)?

    var isOn: Bool { phase == .connecting || phase == .live || phase == .retrying }
    var hasServer: Bool { !server.isEmpty }
    var hasKey: Bool { keyHint != nil }
    var serverHost: String? { BroadcastAddress.host(of: server) }

    #if canImport(Go2RTC)
    @ObservationIgnored private var engine: BroadcastEngine?
    #else
    @ObservationIgnored private var engine: NoEngine?
    private final class NoEngine { func setCameraSound(_ on: Bool) {} }
    #endif
    @ObservationIgnored private var source = ""
    @ObservationIgnored private var awake: NSObjectProtocol?
    @ObservationIgnored private var wasLive = false
    // For the log (`apply`): the server's last words, the last problem, the counters at the last summary.
    @ObservationIgnored private var loggedServerSaid: String?
    @ObservationIgnored private var loggedProblem: String?
    @ObservationIgnored private var lastSummary: Summary?

    private static let defaults = UserDefaults.standard
    private enum Key {
        static let server = "broadcastServer"
        static let quality = "broadcastQuality"
        static let camera = "broadcastCamera"
        static let sound = "broadcastSound"
        static let keySavedAt = "broadcastKeySavedAt"
        /// The keychain item (`KeychainStore`): the stream key.
        static let streamKey = "broadcastStreamKey"
    }

    init() {
        let defaults = Self.defaults
        server = defaults.string(forKey: Key.server) ?? ""
        quality = defaults.string(forKey: Key.quality).flatMap(BroadcastQuality.init(rawValue:)) ?? .p480
        camera = defaults.string(forKey: Key.camera).flatMap(BroadcastCamera.init(rawValue:)) ?? .shown
        cameraSound = defaults.object(forKey: Key.sound) as? Bool ?? true
        keySavedAt = defaults.object(forKey: Key.keySavedAt) as? Date
        if !AppModel.isUIPreview, let key = KeychainStore.get(Key.streamKey), !key.isEmpty {
            keyHint = BroadcastAddress.fingerprint(key)
        } else {
            keySavedAt = nil
        }
        #if DEBUG
        applyDemo()
        #endif
    }

    // MARK: Server and key

    /// A paste (the «Вставить» buttons): the server, the key, or both. Returns what was wrong with it, nil when taken.
    @discardableResult
    func paste(_ text: String) -> BroadcastAddress.Problem? {
        let paste = BroadcastAddress.parse(text)
        if let problem = paste.problem { return problem }
        if let server = paste.server { self.server = server }
        if let key = paste.key { setKey(key) }
        return nil
    }

    /// «Вставить новый ключ» while on the air (nothing to see in Telegram: the key was an earlier stream's): the
    /// stream goes on under the new key at once.
    @discardableResult
    func pasteWhileOn(_ text: String) -> BroadcastAddress.Problem? {
        let paste = BroadcastAddress.parse(text)
        if let problem = paste.problem { return problem }
        guard paste.key != nil else { return .notAKey }
        self.paste(text)
        if isOn {
            print("[broadcast] a new key: reconnecting")
            restart()
        }
        return nil
    }

    func setKey(_ key: String) {
        KeychainStore.set(key, for: Key.streamKey)
        keyHint = BroadcastAddress.fingerprint(key)
        keySavedAt = Date()
        Self.defaults.set(keySavedAt, forKey: Key.keySavedAt)
        if phase == .failed { phase = .off; problem = nil }
    }

    func removeKey() {
        KeychainStore.set("", for: Key.streamKey)
        keyHint = nil
        keySavedAt = nil
        Self.defaults.removeObject(forKey: Key.keySavedAt)
    }

    // MARK: Start and stop

    /// What keeps «Начать эфир» from working now, nil when it can start.
    var startProblem: String? {
        if !hasServer { return String(localized: "Paste the server URL from Telegram first.") }
        if !hasKey { return String(localized: "Paste the stream key from Telegram first.") }
        if sourceProvider?(camera) == nil {
            return String(localized: "The stream needs the camera of the built-in go2rtc.")
        }
        return nil
    }

    func start() {
        guard !isOn, startProblem == nil, let key = KeychainStore.get(Key.streamKey), !key.isEmpty,
              let picked = sourceProvider?(camera) else { return }
        #if DEBUG
        if Self.demoPhase != nil { return }
        #endif
        problem = nil
        rate = 0
        sent = 0
        reconnects = 0
        onAirSince = nil
        wasLive = false
        guard launch(url: BroadcastAddress.url(server: server, key: key), stream: picked.stream, title: picked.title) else { return }
        phase = .connecting
        print("[broadcast] started: \(picked.stream) → \(serverHost ?? "?"), \(quality.rawValue), sound \(cameraSound ? "on" : "off")")
        keepAwake(true)
    }

    func stop() {
        guard engine != nil || phase != .off else { return }
        engine?.stop()
        engine = nil
        phase = .off
        problem = nil
        retryAt = nil
        rate = 0
        keepAwake(false)
        print("[broadcast] stopped after \(ByteCountFormatter.string(fromByteCount: sent, countStyle: .file)), \(reconnects) reconnects")
    }

    /// «Повторить сейчас» while waiting for the next try.
    func retryNow() {
        guard isOn else { return }
        restart()
    }

    /// The camera on screen (or the chosen one) changed: the stream goes on from it, the last frame held until then.
    func sourceChanged() {
        guard isOn, let engine, let picked = sourceProvider?(camera) else { return }
        cameraTitle = picked.title
        guard picked.stream != source else { return }
        source = picked.stream
        engine.setSource(picked.stream)
        print("[broadcast] now from \(picked.stream)")
    }

    /// go2rtc made the stream anew under its name (another quality): the stream reads the new one.
    func streamReplaced(_ stream: String) {
        guard isOn, stream == source else { return }
        engine?.setSource(stream)
    }

    /// For a linked iPhone (`SyncState.broadcast`): nil until the server is set.
    var syncState: SyncBroadcast? {
        guard hasServer else { return nil }
        let phase: SyncBroadcast.Phase = switch self.phase {
        case .off: .off
        case .connecting: .connecting
        case .live: .live
        case .retrying: .retrying
        case .failed: .failed
        }
        let title = isOn ? cameraTitle : (sourceProvider?(camera)?.title ?? "")
        return SyncBroadcast(phase: phase, since: onAirSince, retryAt: retryAt, cameraTitle: title,
                             quality: quality.rawValue, sound: cameraSound, problem: problem, keyHint: keyHint,
                             keySavedAt: keySavedAt)
    }

    // MARK: -

    private func restart() {
        guard let key = KeychainStore.get(Key.streamKey), !key.isEmpty, let picked = sourceProvider?(camera) else { return }
        engine?.stop()
        engine = nil
        _ = launch(url: BroadcastAddress.url(server: server, key: key), stream: picked.stream, title: picked.title)
    }

    private func launch(url: String, stream: String, title: String) -> Bool {
        #if canImport(Go2RTC)
        var options = BroadcastEngine.Options()
        options.width = quality.size.width
        options.height = quality.size.height
        options.bitrate = quality.bitrate
        options.cameraSound = cameraSound
        do {
            let engine = try BroadcastEngine(url: url, options: options)
            engine.onStatus = { [weak self, weak engine] status in
                DispatchQueue.main.async {
                    guard let self, let engine, engine === self.engine else { return }
                    self.apply(status)
                }
            }
            self.engine = engine
            source = stream
            cameraTitle = title
            loggedServerSaid = nil
            loggedProblem = nil
            lastSummary = nil
            engine.start(source: stream)
            return true
        } catch {
            phase = .failed
            problem = error.localizedDescription
            print("[broadcast] couldn't start: \(error.localizedDescription)")
            return false
        }
        #else
        phase = .failed
        problem = String(localized: "The stream needs the camera of the built-in go2rtc.")
        return false
        #endif
    }

    #if canImport(Go2RTC)
    private func apply(_ status: BroadcastStatus) {
        rate = status.rate
        sent = status.sent
        log(status)
        switch status.state {
        case "live":
            if phase != .live { print(wasLive ? "[broadcast] live again (reconnected)" : "[broadcast] live") }
            if phase != .live, wasLive { reconnects += 1 }
            wasLive = true
            phase = .live
            if onAirSince == nil {
                onAirSince = status.liveSince.map { Date(timeIntervalSince1970: $0 / 1000) } ?? Date()
            }
            retryAt = nil
            problem = nil
        case "retrying":
            let error = status.error ?? ""
            if Self.isRefusal(error) {
                // The server said no (a key it doesn't take, a closed stream): trying again won't help.
                problem = Self.readable(error)
                print("[broadcast] refused: \(problem ?? "")")
                engine?.stop()
                engine = nil
                phase = .failed
                retryAt = nil
                keepAwake(false)
                return
            }
            phase = .retrying
            retryAt = status.retryAt.map { Date(timeIntervalSince1970: $0 / 1000) }
            problem = Self.readable(error)
            if error != loggedProblem {
                loggedProblem = error
                print("[broadcast] connection lost: \(error)") // Go's text, the key taken out (`cleanError`)
            }
        case "connecting", "waiting":
            phase = wasLive || status.attempt > 0 ? .retrying : .connecting
        case "stopped":
            break
        default:
            break
        }
    }

    /// The counters at the last summary line.
    private struct Summary {
        var date: Date
        var status: BroadcastStatus
        var stats: BroadcastEngine.Stats
    }

    private static let summaryEvery: TimeInterval = 5 * 60

    /// The log keeps what a frozen stream needs to be told apart: what the server says while the stream lives (Telegram
    /// takes and acknowledges bytes even for a stream nobody sees), and every 5 minutes the traffic, the camera's frames
    /// and the encoder's output since the last line.
    private func log(_ status: BroadcastStatus) {
        if let said = status.serverSaid, said != loggedServerSaid {
            loggedServerSaid = said
            print("[broadcast] server: \(said)") // Go's text, the key taken out (`cleanError`)
        }
        guard status.state == "live", let stats = engine?.statsNow else { return }
        let now = Date()
        guard let last = lastSummary else {
            lastSummary = Summary(date: now, status: status, stats: stats)
            return
        }
        guard now.timeIntervalSince(last.date) >= Self.summaryEvery else { return }
        let seconds = now.timeIntervalSince(last.date)
        let megabits = Double(status.sent - last.status.sent) * 8 / seconds / 1_000_000
        let acks = (status.serverAcks ?? 0) - (last.status.serverAcks ?? 0)
        print(String(format: "[broadcast] %.0f min: %.2f Mbit/s, sent %@ in all, camera frames +%lld, decoded +%ld, "
                     + "encoded +%ld, dropped +%lld, server acks +%ld, reconnects %ld",
                     seconds / 60, megabits, ByteCountFormatter.string(fromByteCount: status.sent, countStyle: .file),
                     status.cameraFrames - last.status.cameraFrames, stats.decoded - last.stats.decoded,
                     stats.encoded - last.stats.encoded, status.dropped - last.status.dropped, acks, reconnects))
        lastSummary = Summary(date: now, status: status, stats: stats)
    }
    #endif

    /// The server's own «no»: a refused connect or publish (`GoMobile/rtmp/waitingpaws.go` `statusError`).
    static func isRefusal(_ error: String) -> Bool {
        error.hasPrefix("rtmp: connect:") || error.hasPrefix("rtmp: publish:") || error.hasPrefix("rtmp: createStream:")
            || error.hasPrefix("rtmp: the server refused")
    }

    /// Go's error, in words for the popover (it never holds the key: `cleanError` takes it out).
    static func readable(_ error: String) -> String {
        let lower = error.lowercased()
        if lower.contains("no such host") || lower.contains("network is unreachable") || lower.contains("no route") {
            return String(localized: "No internet connection")
        }
        if lower.contains("i/o timeout") || lower.contains("deadline exceeded") {
            return String(localized: "Telegram’s server is not answering")
        }
        if lower.contains("broken pipe") || lower.contains("connection reset") || lower.contains("eof") {
            return String(localized: "The connection to Telegram broke off")
        }
        if lower.contains("connection refused") { return String(localized: "Telegram’s server refused the connection") }
        if isRefusal(error) {
            let said = error.split(separator: ":", maxSplits: 2).last.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
            return String(localized: "Telegram refused the stream: \(said)")
        }
        return error
    }

    private func keepAwake(_ on: Bool) {
        if on, awake == nil {
            awake = ProcessInfo.processInfo.beginActivity(options: [.idleSystemSleepDisabled, .userInitiated],
                                                         reason: "Live stream to Telegram")
        } else if !on, let awake {
            ProcessInfo.processInfo.endActivity(awake)
            self.awake = nil
        }
    }

    // MARK: Demo

    #if DEBUG
    /// `--demo-broadcast off|connecting|live|retrying|failed|empty`: the stream's controls in that state, nothing sent
    /// (`--demo-broadcast-popover` opens the header's popover; Settings show it under «Эфир»).
    static let demoPhase = SetupDemo.argument(after: "--demo-broadcast")

    private func applyDemo() {
        guard let demo = Self.demoPhase else { return }
        server = demo == "empty" ? "" : "rtmps://dc4-1.rtmp.t.me/s/"
        keyHint = demo == "empty" ? nil : "12••••St"
        keySavedAt = demo == "empty" ? nil : Date().addingTimeInterval(-4 * 60)
        cameraTitle = "C302"
        switch demo {
        case "connecting": phase = .connecting
        case "live":
            phase = .live
            onAirSince = Date().addingTimeInterval(-(6 * 60 + 38))
            rate = 912
            sent = 46_000_000
        case "retrying":
            phase = .retrying
            onAirSince = Date().addingTimeInterval(-(6 * 60 + 31))
            retryAt = Date().addingTimeInterval(5)
            problem = String(localized: "The connection to Telegram broke off")
            reconnects = 1
        case "failed":
            phase = .failed
            let said = "NetStream.Publish.BadName"
            problem = String(localized: "Telegram refused the stream: \(said)")
        default: phase = .off
        }
    }
    #endif
}
#endif
