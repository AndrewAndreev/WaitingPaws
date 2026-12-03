#if os(macOS) && canImport(Go2RTC)
import CoreImage
import CoreVideo
import Foundation
import Go2RTC
import QuartzCore

/// What the Go side reports (GoMobile/mobile/broadcast.go BroadcastStatus).
struct BroadcastStatus: Decodable, Equatable {
    var state: String
    var error: String?
    var server: String?
    var retryAt: Double?
    var liveSince: Double?
    var attempt: Int
    var sent: Int64
    var rate: Int
    var dropped: Int64
    var source: String?
    var cameraFrames: Int64
    var cameraError: String?
    var serverSaid: String?
    var serverAcks: Int?
    var serverReceived: Int64?

    static let idle = BroadcastStatus(state: "stopped", attempt: 0, sent: 0, rate: 0, dropped: 0, cameraFrames: 0)
}

/// One live stream from a go2rtc camera stream to an RTMP(S) address: the camera's frames come from Go, are decoded,
/// composed with the overlay and encoded again on a steady clock (frames repeat while the camera stalls, so the
/// stream never pauses), and go back to Go, which keeps the connection to the server.
final class BroadcastEngine: NSObject, MobileBroadcastEventsProtocol {
    struct Options: Equatable {
        var width = 854
        var height = 480
        var fps = 20
        var bitrate = 900_000
        var cameraSound = true
        /// Send an AAC track (silence when the camera's sound is off). Off: video only.
        var audioTrack = true
        /// A keyframe this often (`BroadcastVideoEncoder`). 2 s is what was tried live; 1 s may lower the viewers'
        /// delay at the cost of a little more of the bitrate on keyframes.
        var keyframeSeconds = 2
    }

    /// Status changes (on a background queue).
    var onStatus: ((BroadcastStatus) -> Void)?

    let options: Options
    private let broadcast: MobileBroadcast
    private let decoder = BroadcastVideoDecoder()
    private let compositor: BroadcastCompositor
    private let encoder: BroadcastVideoEncoder
    private let sound: BroadcastAudio
    private let overlays = BroadcastOverlayRenderer()

    private let decodeQueue = DispatchQueue(label: "broadcast.decode", qos: .userInitiated)
    private let tickQueue = DispatchQueue(label: "broadcast.tick", qos: .userInitiated)
    private var timer: DispatchSourceTimer?

    private let lock = NSLock()
    private var latest: CVPixelBuffer?
    private var latestAt: CFTimeInterval = 0
    private var overlay: BroadcastOverlay?
    private var source = ""
    private var startedAt: CFTimeInterval = 0
    private var lastReattach: CFTimeInterval = 0
    // Tick queue only, for the log: the notice is up; attaches again in this quiet stretch.
    private var cameraQuiet = false
    private var quietReattaches = 0
    private var stats = Stats()

    /// The counters, safe from any thread.
    var statsNow: Stats {
        lock.lock(); defer { lock.unlock() }
        return stats
    }

    struct Stats {
        var encoded = 0
        var decoded = 0
        var composeMs = 0.0
        var encodedBytes = 0
    }

    /// Milliseconds on the stream's clock at its start (> 0: go2rtc's FLV writer takes a zero as "not set").
    private static let clockStart: Int64 = 1000

    init(url: String, options: Options) throws {
        self.options = options
        guard let encoder = BroadcastVideoEncoder(width: options.width, height: options.height, fps: options.fps,
                                                  bitrate: options.bitrate, keyframeSeconds: options.keyframeSeconds),
              let audio = BroadcastAudio() else {
            throw NSError(domain: "Broadcast", code: 1, userInfo: [NSLocalizedDescriptionKey: "VideoToolbox or AAC unavailable"])
        }
        self.encoder = encoder
        self.sound = audio
        compositor = BroadcastCompositor(width: options.width, height: options.height)
        let relay = EventsRelay()
        var error: NSError?
        guard let broadcast = MobileNewBroadcast(url, options.audioTrack, relay, &error) else {
            throw error ?? NSError(domain: "Broadcast", code: 2)
        }
        self.broadcast = broadcast
        super.init()
        relay.target = self
        sound.cameraSound = options.cameraSound
        if options.audioTrack { broadcast.setAudioFormat(BroadcastAudio.sampleRate, channels: 1) }
        decoder.onFrame = { [weak self] frame in self?.received(frame) }
        encoder.onFrame = { [weak self] data, milliseconds, keyframe in
            guard let self else { return }
            self.lock.lock(); self.stats.encodedBytes += data.count; self.lock.unlock()
            self.broadcast.pushVideo(data, timestampMs: milliseconds, keyframe: keyframe)
        }
    }

    func start(source: String) {
        setSource(source)
        broadcast.start()
        startedAt = CACurrentMediaTime()
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: tickQueue)
        timer.schedule(deadline: .now(), repeating: .nanoseconds(1_000_000_000 / options.fps), leeway: .milliseconds(2))
        timer.setEventHandler { [weak self] in self?.tick() }
        self.timer = timer
        timer.resume()
    }

    func stop() {
        timer?.cancel()
        timer = nil
        broadcast.stop()
        tickQueue.sync { encoder.invalidate() }
        decodeQueue.sync { decoder.invalidate() }
    }

    /// Follow another camera stream (the picture keeps going: the last frame stays until the new camera's first one).
    func setSource(_ name: String) {
        lock.lock(); source = name; lastReattach = CACurrentMediaTime(); lock.unlock()
        broadcast.setSource(name)
    }

    func setOverlay(_ overlay: BroadcastOverlay?) {
        lock.lock(); self.overlay = overlay; lock.unlock()
    }

    func setCameraSound(_ on: Bool) { sound.cameraSound = on }

    var status: BroadcastStatus {
        (try? JSONDecoder().decode(BroadcastStatus.self, from: Data(broadcast.status().utf8))) ?? .idle
    }

    // MARK: - The clock

    private func tick() {
        let now = CACurrentMediaTime()
        let milliseconds = Self.clockStart + Int64((now - startedAt) * 1000)
        lock.lock()
        let frame = latest
        let age = latestAt > 0 ? now - latestAt : .infinity
        let overlay = self.overlay
        let source = self.source
        let sinceReattach = now - lastReattach
        lock.unlock()

        // go2rtc reconnects a lost camera by itself; a viewer that stays without frames is attached again.
        if age > 10, sinceReattach > 10, !source.isEmpty {
            quietReattaches += 1
            if quietReattaches % 30 == 1 { // the first one, then every ~5 min
                print("[broadcast] no camera frames \(age.isFinite ? "for \(Int(age)) s" : "yet"): attaching to \(source) again")
            }
            setSource(source)
        }

        let notice: String
        if frame == nil { notice = String(localized: "Connecting to the camera…") }
        else if age > 3 { notice = String(localized: "The camera is not responding") }
        else { notice = "" }
        let quiet = frame != nil && age > 3
        if quiet != cameraQuiet {
            cameraQuiet = quiet
            if !quiet { quietReattaches = 0 }
            print(quiet ? "[broadcast] no camera frames for 3 s: holding the last one with a notice"
                        : "[broadcast] camera frames again")
        }

        let begin = CACurrentMediaTime()
        let canvas = CGSize(width: options.width, height: options.height)
        let image = overlays.image(overlay, notice: notice, canvas: canvas)
        guard let output = compositor.compose(frame: frame, overlay: image) else { return }
        encoder.encode(output, milliseconds: milliseconds)
        let spent = (CACurrentMediaTime() - begin) * 1000

        if options.audioTrack {
            for (frame, timestamp) in sound.frames(until: milliseconds, startMilliseconds: Self.clockStart) {
                broadcast.pushAudio(frame, timestamp: timestamp)
            }
        }

        lock.lock()
        stats.encoded += 1
        stats.composeMs = stats.composeMs * 0.95 + spent * 0.05
        lock.unlock()
    }

    private func received(_ frame: CVPixelBuffer) {
        lock.lock()
        latest = frame
        latestAt = CACurrentMediaTime()
        stats.decoded += 1
        lock.unlock()
    }

    // MARK: - MobileBroadcastEventsProtocol (Go's goroutines)

    func track(_ kind: String?, codec: String?, clockRate: Int, channels: Int, fmtp: String?) {
        let codec = codec ?? ""
        if kind == "video" {
            let fmtp = fmtp ?? ""
            decodeQueue.async { self.decoder.reset(codec: codec, fmtp: fmtp) }
        } else {
            sound.track(codec: codec, clockRate: clockRate, channels: channels)
        }
    }

    func video(_ data: Data?, timestamp: Int64) {
        // gomobile lends Go's memory for the call only: copy before leaving it.
        guard let data, let copy = Self.copy(data) else { return }
        decodeQueue.async { self.decoder.decode(copy) }
    }

    func audio(_ data: Data?, timestamp: Int64) {
        guard let data, let copy = Self.copy(data) else { return }
        sound.input(copy)
    }

    func keyframeNeeded() {
        encoder.requestKeyframe()
    }

    func state(_ status: String?) {
        guard let status, let decoded = try? JSONDecoder().decode(BroadcastStatus.self, from: Data(status.utf8)) else { return }
        onStatus?(decoded)
    }

    private static func copy(_ data: Data) -> Data? {
        guard !data.isEmpty else { return nil }
        return data.withUnsafeBytes { Data(bytes: $0.baseAddress!, count: $0.count) }
    }
}

/// Go holds its events object for the stream's whole life; this relay keeps that from holding the engine.
private final class EventsRelay: NSObject, MobileBroadcastEventsProtocol {
    weak var target: BroadcastEngine?

    func track(_ kind: String?, codec: String?, clockRate: Int, channels: Int, fmtp: String?) {
        target?.track(kind, codec: codec, clockRate: clockRate, channels: channels, fmtp: fmtp)
    }
    func video(_ data: Data?, timestamp: Int64) { target?.video(data, timestamp: timestamp) }
    func audio(_ data: Data?, timestamp: Int64) { target?.audio(data, timestamp: timestamp) }
    func keyframeNeeded() { target?.keyframeNeeded() }
    func state(_ status: String?) { target?.state(status) }
}
#endif
