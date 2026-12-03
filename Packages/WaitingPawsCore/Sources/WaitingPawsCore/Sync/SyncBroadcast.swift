import Foundation

/// Mac → iPhone, in `SyncState.broadcast`: the live stream to Telegram («Эфир»), for the iPhone's antenna button and
/// its «Начать эфир» sheet. Only a Mac that takes `SyncCommand.startBroadcast` / `.stopBroadcast` sends it, and only
/// once its server's address is saved: an iPhone shows the stream's controls only then (an unknown command would close
/// the link to an older Mac).
public struct SyncBroadcast: Codable, Equatable {
    public enum Phase: String, Codable, Equatable {
        case off, connecting, live, retrying
        /// The server refused the stream (`problem` says why); a new key or a new start is needed.
        case failed

        /// A phase from a later Mac reads as «connecting» (something is going on) instead of failing the whole state.
        public init(from decoder: Decoder) throws {
            self = Phase(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .connecting
        }
    }

    public var phase: Phase
    /// On the air since (live) — the stream's own time, the Mac's clock.
    public var since: Date?
    /// The next try (retrying).
    public var retryAt: Date?
    /// The camera streamed («C302»).
    public var cameraTitle: String
    /// «480p», «720p».
    public var quality: String
    /// The camera's sound goes along.
    public var sound: Bool
    /// What went wrong last, in the Mac's words (retrying, failed).
    public var problem: String?
    /// The saved key's `BroadcastAddress.fingerprint` («12••••St»), nil without one: the key itself stays on the Mac.
    public var keyHint: String?
    /// When that key was pasted: Telegram gives a new one for every live stream, so an old one is likely stale.
    public var keySavedAt: Date?

    public init(phase: Phase, since: Date? = nil, retryAt: Date? = nil, cameraTitle: String, quality: String, sound: Bool,
                problem: String? = nil, keyHint: String? = nil, keySavedAt: Date? = nil) {
        self.phase = phase
        self.since = since
        self.retryAt = retryAt
        self.cameraTitle = cameraTitle
        self.quality = quality
        self.sound = sound
        self.problem = problem
        self.keyHint = keyHint
        self.keySavedAt = keySavedAt
    }

    /// The stream is on (connecting, live or retrying): «Остановить эфир» is what the user can do.
    public var isOn: Bool { phase == .connecting || phase == .live || phase == .retrying }
}

extension SyncCommand {
    /// The command for a log: a stream key only by its `BroadcastAddress.fingerprint` (logs are kept on disk and
    /// shared for debugging; the key would let anyone stream into the channel).
    public var logText: String {
        if case .startBroadcast(let server, let key) = self {
            return "startBroadcast(server: \(server.flatMap(BroadcastAddress.host) ?? "saved"), "
                + "key: \(key.map(BroadcastAddress.fingerprint) ?? "saved"))"
        }
        return "\(self)"
    }
}
