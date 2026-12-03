#if os(macOS)
import AVFoundation
import Foundation

/// The live stream's sound: AAC-LC, 48 kHz mono, one 1024-sample frame after another on the stream's own clock.
/// With the camera's sound on, its Opus or G.711 is decoded into a short buffer (a quarter second, to ride out the
/// camera's uneven delivery) and played from there; otherwise, or while the camera is silent, the frames carry silence,
/// so the stream always has its audio track (RTMP services expect one).
final class BroadcastAudio {
    static let sampleRate = 48_000
    static let frameSize = 1024
    /// Buffered camera sound before playing starts, and the most kept (more is dropped: the delay stays bounded).
    private static let prime = sampleRate / 4
    private static let ceiling = sampleRate

    /// The camera's sound goes into the stream (else silence).
    var cameraSound = true
    private(set) var failures = 0

    private let lock = NSLock()
    private var buffer: [Float] = []
    private var playing = false
    private var produced: Int64 = 0

    private var codec = ""
    private var clockRate = 0
    private var opus: AVAudioConverter?
    private var opusFormat: AVAudioFormat?
    private var resampler: AVAudioConverter?
    private let pcmFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(sampleRate), channels: 1,
                                          interleaved: false)!
    private let encoder: AVAudioConverter
    private let aacFormat: AVAudioFormat

    init?() {
        var description = AudioStreamBasicDescription(mSampleRate: Double(Self.sampleRate), mFormatID: kAudioFormatMPEG4AAC,
                                                      mFormatFlags: UInt32(MPEG4ObjectID.AAC_LC.rawValue),
                                                      mBytesPerPacket: 0, mFramesPerPacket: UInt32(Self.frameSize),
                                                      mBytesPerFrame: 0, mChannelsPerFrame: 1, mBitsPerChannel: 0,
                                                      mReserved: 0)
        guard let aac = AVAudioFormat(streamDescription: &description),
              let encoder = AVAudioConverter(from: pcmFormat, to: aac) else { return nil }
        encoder.bitRate = 64_000
        self.aacFormat = aac
        self.encoder = encoder
    }

    // MARK: - Camera sound in (go2rtc's goroutine; one track at a time)

    func track(codec: String, clockRate: Int, channels: Int) {
        lock.lock(); defer { lock.unlock() }
        self.codec = codec
        self.clockRate = clockRate
        opus = nil
        resampler = nil
        buffer.removeAll(keepingCapacity: true)
        playing = false
    }

    func input(_ packet: Data) {
        lock.lock()
        let codec = self.codec, clockRate = self.clockRate, enabled = cameraSound
        lock.unlock()
        guard enabled, !packet.isEmpty else { return }
        let samples: [Float]?
        switch codec {
        case "OPUS": samples = decodeOpus(packet)
        case "PCMA": samples = resample(G711.decode(packet, aLaw: true), from: clockRate)
        case "PCMU": samples = resample(G711.decode(packet, aLaw: false), from: clockRate)
        default: samples = nil // AAC and others: silence for now
        }
        guard let samples, !samples.isEmpty else { return }
        lock.lock()
        buffer.append(contentsOf: samples)
        if buffer.count > Self.ceiling { buffer.removeFirst(buffer.count - Self.prime) }
        lock.unlock()
    }

    // MARK: - AAC out (the stream's clock)

    /// The AAC frames due by `milliseconds` on the stream's clock (which starts at `startMilliseconds`), each with its
    /// timestamp in samples.
    func frames(until milliseconds: Int64, startMilliseconds: Int64) -> [(Data, Int64)] {
        let due = (milliseconds - startMilliseconds) * Int64(Self.sampleRate) / 1000
        var out: [(Data, Int64)] = []
        while produced + Int64(Self.frameSize) <= due {
            let block = nextBlock()
            produced += Int64(Self.frameSize)
            for frame in encode(block) {
                out.append((frame, Int64(startMilliseconds) * Int64(Self.sampleRate) / 1000 + encodedCount))
                encodedCount += Int64(Self.frameSize)
            }
        }
        return out
    }

    private var encodedCount: Int64 = 0

    private func nextBlock() -> AVAudioPCMBuffer {
        let block = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: AVAudioFrameCount(Self.frameSize))!
        block.frameLength = AVAudioFrameCount(Self.frameSize)
        let channel = block.floatChannelData![0]
        lock.lock()
        if !playing, buffer.count >= Self.prime { playing = true }
        if playing, buffer.count >= Self.frameSize {
            buffer.withUnsafeBufferPointer { channel.update(from: $0.baseAddress!, count: Self.frameSize) }
            buffer.removeFirst(Self.frameSize)
        } else {
            channel.update(repeating: 0, count: Self.frameSize)
            if playing { playing = false } // ran dry: wait for the cushion again
        }
        lock.unlock()
        return block
    }

    private func encode(_ block: AVAudioPCMBuffer) -> [Data] {
        let output = AVAudioCompressedBuffer(format: aacFormat, packetCapacity: 8,
                                             maximumPacketSize: max(encoder.maximumOutputPacketSize, 1536))
        var fed = false
        var error: NSError?
        let status = encoder.convert(to: output, error: &error) { _, state in
            if fed { state.pointee = .noDataNow; return nil }
            fed = true
            state.pointee = .haveData
            return block
        }
        guard status != .error, let descriptions = output.packetDescriptions else { failures += 1; return [] }
        var frames: [Data] = []
        for index in 0..<Int(output.packetCount) {
            let description = descriptions[index]
            let start = output.data.advanced(by: Int(description.mStartOffset))
            frames.append(Data(bytes: start, count: Int(description.mDataByteSize)))
        }
        return frames
    }

    // MARK: - Decoding

    private func decodeOpus(_ packet: Data) -> [Float]? {
        let frames = Self.opusFrames(packet)
        guard frames > 0 else { return nil }
        if opus == nil {
            var description = AudioStreamBasicDescription(mSampleRate: 48_000, mFormatID: kAudioFormatOpus, mFormatFlags: 0,
                                                          mBytesPerPacket: 0, mFramesPerPacket: UInt32(frames),
                                                          mBytesPerFrame: 0, mChannelsPerFrame: 1, mBitsPerChannel: 0,
                                                          mReserved: 0)
            guard let format = AVAudioFormat(streamDescription: &description),
                  let converter = AVAudioConverter(from: format, to: pcmFormat) else { failures += 1; return nil }
            opusFormat = format
            opus = converter
        }
        guard let opus, let opusFormat else { return nil }
        let input = AVAudioCompressedBuffer(format: opusFormat, packetCapacity: 1, maximumPacketSize: packet.count)
        packet.withUnsafeBytes { input.data.copyMemory(from: $0.baseAddress!, byteCount: packet.count) }
        input.packetDescriptions?.pointee = AudioStreamPacketDescription(mStartOffset: 0,
                                                                         mVariableFramesInPacket: UInt32(frames),
                                                                         mDataByteSize: UInt32(packet.count))
        input.packetCount = 1
        input.byteLength = UInt32(packet.count)
        let output = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: AVAudioFrameCount(max(frames, 5760)))!
        var fed = false
        var error: NSError?
        let status = opus.convert(to: output, error: &error) { _, state in
            if fed { state.pointee = .noDataNow; return nil }
            fed = true
            state.pointee = .haveData
            return input
        }
        guard status != .error, let channel = output.floatChannelData?[0] else { failures += 1; return nil }
        return Array(UnsafeBufferPointer(start: channel, count: Int(output.frameLength)))
    }

    private func resample(_ samples: [Float], from rate: Int) -> [Float]? {
        guard rate > 0, !samples.isEmpty else { return nil }
        if rate == Self.sampleRate { return samples }
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(rate), channels: 1, interleaved: false)!
        if resampler == nil { resampler = AVAudioConverter(from: format, to: pcmFormat) }
        guard let resampler, let input = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count))
        else { return nil }
        input.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { input.floatChannelData![0].update(from: $0.baseAddress!, count: samples.count) }
        let capacity = AVAudioFrameCount(samples.count * Self.sampleRate / rate + 64)
        let output = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: capacity)!
        var fed = false
        var error: NSError?
        let status = resampler.convert(to: output, error: &error) { _, state in
            if fed { state.pointee = .noDataNow; return nil }
            fed = true
            state.pointee = .haveData
            return input
        }
        guard status != .error, let channel = output.floatChannelData?[0] else { failures += 1; return nil }
        return Array(UnsafeBufferPointer(start: channel, count: Int(output.frameLength)))
    }

    /// Samples at 48 kHz in an Opus packet, from its TOC byte (RFC 6716 3.1).
    static func opusFrames(_ packet: Data) -> Int {
        guard let toc = packet.first else { return 0 }
        let config = Int(toc >> 3)
        let perFrame: Int // in 1/400 s units × 48 kHz
        switch config {
        case 0...11: perFrame = [480, 960, 1920, 2880][config % 4]
        case 12...15: perFrame = [480, 960][config % 2]
        default: perFrame = [120, 240, 480, 960][config % 4]
        }
        let count: Int
        switch toc & 0x03 {
        case 0: count = 1
        case 1, 2: count = 2
        default: count = packet.count > 1 ? Int(packet[packet.startIndex + 1] & 0x3F) : 0
        }
        return perFrame * count
    }
}

/// G.711 A-law and µ-law to float samples.
enum G711 {
    static func decode(_ data: Data, aLaw: Bool) -> [Float] {
        data.map { aLaw ? alaw[Int($0)] : ulaw[Int($0)] }
    }

    private static let alaw: [Float] = (0..<256).map { value in
        var a = Int(value) ^ 0x55
        let sign = a & 0x80
        a &= 0x7F
        let exponent = a >> 4
        var sample = (a & 0x0F) << 4
        sample += 8
        if exponent != 0 { sample = (sample + 0x100) << (exponent - 1) }
        return Float(sign != 0 ? sample : -sample) / 32768
    }

    private static let ulaw: [Float] = (0..<256).map { value in
        let u = ~Int(value) & 0xFF
        let sign = u & 0x80
        let exponent = (u >> 4) & 0x07
        let mantissa = u & 0x0F
        let sample = ((mantissa << 3) + 0x84) << exponent - 0x84
        return Float(sign != 0 ? -sample : sample) / 32768
    }
}
#endif
