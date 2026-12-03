#if os(macOS)
import CoreImage
import CoreMedia
import CoreVideo
import Foundation
import VideoToolbox

// The live stream's picture (TelegramBroadcast): the camera's H.265/H.264 frames are decoded by VideoToolbox, scaled into
// the stream's fixed size with the overlay on top by Core Image (GPU), and encoded again as H.264, the only video codec
// RTMP carries. Nothing here touches the player or the recording: they keep the camera's own stream.

/// AVCC (4-byte big-endian lengths) split into NAL units, without copying.
enum AVCC {
    static func units(_ data: Data) -> [Data] {
        var units: [Data] = []
        var i = data.startIndex
        while i + 4 <= data.endIndex {
            let size = Int(data[i]) << 24 | Int(data[i + 1]) << 16 | Int(data[i + 2]) << 8 | Int(data[i + 3])
            let start = i + 4
            guard size > 0, start + size <= data.endIndex else { break }
            units.append(data[start..<start + size])
            i = start + size
        }
        return units
    }

    static func join(_ units: [Data]) -> Data {
        var out = Data(capacity: units.reduce(0) { $0 + $1.count + 4 })
        for unit in units {
            var size = UInt32(unit.count).bigEndian
            withUnsafeBytes(of: &size) { out.append(contentsOf: $0) }
            out.append(unit)
        }
        return out
    }
}

/// Decodes the camera's frames (AVCC as go2rtc gives them, parameter sets before keyframes) into pixel buffers.
/// Not thread-safe: one queue calls `decode`; `onFrame` comes on VideoToolbox's thread.
final class BroadcastVideoDecoder {
    var onFrame: ((CVPixelBuffer) -> Void)?
    private(set) var codec = "H265"
    private(set) var size = CGSize.zero
    private var session: VTDecompressionSession?
    private var format: CMVideoFormatDescription?
    private var parameterSets: [Data] = []
    private var pending: [UInt8: Data] = [:]
    private(set) var failures = 0

    /// A new track: forget the old format (the next keyframe brings the new one).
    func reset(codec: String, fmtp: String) {
        invalidate()
        self.codec = codec
        pending = [:]
        // go2rtc's fmtp carries the parameter sets as sprop-vps/sps/pps (H.265) or sprop-parameter-sets (H.264).
        for part in fmtp.split(separator: ";") {
            let pair = part.split(separator: "=", maxSplits: 1).map(String.init)
            guard pair.count == 2 else { continue }
            let values = pair[1].split(separator: ",").compactMap { Data(base64Encoded: String($0)) }
            for value in values where !value.isEmpty { pending[nalType(value)] = value }
        }
    }

    func invalidate() {
        if let session { VTDecompressionSessionInvalidate(session) }
        session = nil
        format = nil
        parameterSets = []
    }

    func decode(_ avcc: Data) {
        let units = AVCC.units(avcc)
        guard !units.isEmpty else { return }
        var frame: [Data] = []
        var keyframe = false
        for unit in units {
            let type = nalType(unit)
            if isParameterSet(type) {
                pending[type] = unit
            } else {
                if isKeyframe(type) { keyframe = true }
                frame.append(unit)
            }
        }
        if keyframe, let sets = completeParameterSets(), sets != parameterSets {
            makeSession(sets)
        }
        guard let session, let format, !frame.isEmpty else { return }
        guard let sample = Self.sample(AVCC.join(frame), format: format) else { return }
        let status = VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample,
                                                       flags: [._EnableAsynchronousDecompression],
                                                       infoFlagsOut: nil) { [weak self] status, _, image, _, _ in
            guard let self else { return }
            if status == noErr, let image { self.onFrame?(image) } else if status != noErr { self.failures += 1 }
        }
        if status != noErr {
            failures += 1
            // A broken session (the camera changed its stream) is rebuilt at the next keyframe.
            if status == kVTInvalidSessionErr { invalidate() }
        }
    }

    // MARK: - Internals

    private var isHEVC: Bool { codec == "H265" }

    private func nalType(_ unit: Data) -> UInt8 {
        guard let first = unit.first else { return 0 }
        return isHEVC ? (first >> 1) & 0x3F : first & 0x1F
    }

    private func isParameterSet(_ type: UInt8) -> Bool {
        isHEVC ? (32...34).contains(type) : type == 7 || type == 8
    }

    private func isKeyframe(_ type: UInt8) -> Bool {
        isHEVC ? (16...21).contains(type) : type == 5
    }

    private func completeParameterSets() -> [Data]? {
        let types: [UInt8] = isHEVC ? [32, 33, 34] : [7, 8]
        let sets = types.compactMap { pending[$0] }
        return sets.count == types.count ? sets : nil
    }

    private func makeSession(_ sets: [Data]) {
        invalidate()
        var description: CMFormatDescription?
        let status: OSStatus = Self.withPointers(sets) { pointers, sizes in
            if isHEVC {
                return CMVideoFormatDescriptionCreateFromHEVCParameterSets(
                    allocator: kCFAllocatorDefault, parameterSetCount: sets.count, parameterSetPointers: pointers,
                    parameterSetSizes: sizes, nalUnitHeaderLength: 4, extensions: nil, formatDescriptionOut: &description)
            }
            return CMVideoFormatDescriptionCreateFromH264ParameterSets(
                allocator: kCFAllocatorDefault, parameterSetCount: sets.count, parameterSetPointers: pointers,
                parameterSetSizes: sizes, nalUnitHeaderLength: 4, formatDescriptionOut: &description)
        }
        guard status == noErr, let description else { failures += 1; return }
        let dimensions = CMVideoFormatDescriptionGetDimensions(description)
        size = CGSize(width: Int(dimensions.width), height: Int(dimensions.height))
        let attributes: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any](),
            kCVPixelBufferMetalCompatibilityKey: true,
        ]
        var created: VTDecompressionSession?
        let sessionStatus = VTDecompressionSessionCreate(allocator: kCFAllocatorDefault, formatDescription: description,
                                                         decoderSpecification: nil,
                                                         imageBufferAttributes: attributes as CFDictionary,
                                                         outputCallback: nil, decompressionSessionOut: &created)
        guard sessionStatus == noErr, let created else { failures += 1; return }
        VTSessionSetProperty(created, key: kVTDecompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        session = created
        format = description
        parameterSets = sets
    }

    private static func withPointers<R>(_ sets: [Data],
                                        _ body: (UnsafePointer<UnsafePointer<UInt8>>, UnsafePointer<Int>) -> R) -> R {
        let buffers = sets.map { set -> UnsafeMutablePointer<UInt8> in
            let pointer = UnsafeMutablePointer<UInt8>.allocate(capacity: set.count)
            set.copyBytes(to: pointer, count: set.count)
            return pointer
        }
        defer { buffers.forEach { $0.deallocate() } }
        let pointers = buffers.map { UnsafePointer($0) }
        let sizes = sets.map(\.count)
        return pointers.withUnsafeBufferPointer { p in sizes.withUnsafeBufferPointer { s in body(p.baseAddress!, s.baseAddress!) } }
    }

    private static func sample(_ data: Data, format: CMVideoFormatDescription) -> CMSampleBuffer? {
        var block: CMBlockBuffer?
        guard CMBlockBufferCreateWithMemoryBlock(allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: data.count,
                                                 blockAllocator: kCFAllocatorDefault, customBlockSource: nil,
                                                 offsetToData: 0, dataLength: data.count, flags: 0,
                                                 blockBufferOut: &block) == noErr, let block else { return nil }
        let copied = data.withUnsafeBytes { raw in
            CMBlockBufferReplaceDataBytes(with: raw.baseAddress!, blockBuffer: block, offsetIntoDestination: 0,
                                          dataLength: data.count)
        }
        guard copied == noErr else { return nil }
        var sample: CMSampleBuffer?
        var size = data.count
        guard CMSampleBufferCreateReady(allocator: kCFAllocatorDefault, dataBuffer: block, formatDescription: format,
                                        sampleCount: 1, sampleTimingEntryCount: 0, sampleTimingArray: nil,
                                        sampleSizeEntryCount: 1, sampleSizeArray: &size,
                                        sampleBufferOut: &sample) == noErr else { return nil }
        return sample
    }
}

/// Puts the camera picture into the stream's fixed size (fit, black bars) with the overlay on top. Core Image on the GPU.
final class BroadcastCompositor {
    let width: Int
    let height: Int
    private let context: CIContext
    private var pool: CVPixelBufferPool?
    private let black: CIImage

    init(width: Int, height: Int) {
        self.width = width
        self.height = height
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        context = CIContext(options: [.workingColorSpace: space, .outputColorSpace: space, .cacheIntermediates: false])
        black = CIImage(color: CIColor(red: 0, green: 0, blue: 0)).cropped(to: CGRect(x: 0, y: 0, width: width, height: height))
        let attributes: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey: width,
            kCVPixelBufferHeightKey: height,
            kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any](),
            kCVPixelBufferMetalCompatibilityKey: true,
        ]
        CVPixelBufferPoolCreate(kCFAllocatorDefault, [kCVPixelBufferPoolMinimumBufferCountKey: 4] as CFDictionary,
                                attributes as CFDictionary, &pool)
    }

    /// The output frame: `frame` scaled to fit (nil: black), then `overlay` (already in output coordinates).
    func compose(frame: CVPixelBuffer?, overlay: CIImage?) -> CVPixelBuffer? {
        guard let pool else { return nil }
        var image = black
        if let frame {
            let source = CIImage(cvPixelBuffer: frame)
            let extent = source.extent
            if extent.width > 0, extent.height > 0 {
                let scale = min(CGFloat(width) / extent.width, CGFloat(height) / extent.height)
                let x = (CGFloat(width) - extent.width * scale) / 2
                let y = (CGFloat(height) - extent.height * scale) / 2
                image = source.transformed(by: CGAffineTransform(scaleX: scale, y: scale)
                    .concatenating(CGAffineTransform(translationX: x, y: y))).composited(over: black)
            }
        }
        if let overlay { image = overlay.composited(over: image) }
        var output: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &output) == kCVReturnSuccess, let output else {
            return nil
        }
        context.render(image.cropped(to: CGRect(x: 0, y: 0, width: width, height: height)), to: output)
        return output
    }
}

/// H.264 for RTMP: no B-frames (FLV here carries no composition offsets), a keyframe every 2 s, constant average rate.
/// `onFrame` gets AVCC with SPS and PPS in front of every keyframe, on VideoToolbox's thread.
final class BroadcastVideoEncoder {
    let width: Int
    let height: Int
    let fps: Int
    private(set) var bitrate: Int
    var onFrame: ((Data, Int64, Bool) -> Void)?
    private var session: VTCompressionSession?
    private var forceKeyframe = false
    private let lock = NSLock()
    private(set) var failures = 0

    /// `keyframeSeconds`: a keyframe this often. With 2 s Telegram's viewers were about 8 s behind the camera's clock
    /// (2026-12-03); a shorter interval may cut that (if Telegram cuts its pieces at keyframes) — not tried yet.
    init?(width: Int, height: Int, fps: Int, bitrate: Int, keyframeSeconds: Int = 2) {
        self.width = width
        self.height = height
        self.fps = fps
        self.bitrate = bitrate
        var created: VTCompressionSession?
        let status = VTCompressionSessionCreate(allocator: kCFAllocatorDefault, width: Int32(width), height: Int32(height),
                                                codecType: kCMVideoCodecType_H264, encoderSpecification: nil,
                                                imageBufferAttributes: nil, compressedDataAllocator: nil,
                                                outputCallback: nil, refcon: nil, compressionSessionOut: &created)
        guard status == noErr, let created else { return nil }
        session = created
        let properties: [CFString: Any] = [
            kVTCompressionPropertyKey_RealTime: true,
            kVTCompressionPropertyKey_ProfileLevel: kVTProfileLevel_H264_Main_AutoLevel,
            kVTCompressionPropertyKey_AllowFrameReordering: false,
            kVTCompressionPropertyKey_MaxKeyFrameInterval: fps * keyframeSeconds,
            kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration: keyframeSeconds,
            kVTCompressionPropertyKey_ExpectedFrameRate: fps,
        ]
        for (key, value) in properties { VTSessionSetProperty(created, key: key, value: value as CFTypeRef) }
        setBitrate(bitrate)
        VTCompressionSessionPrepareToEncodeFrames(created)
    }

    deinit { invalidate() }

    func invalidate() {
        if let session {
            VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
            VTCompressionSessionInvalidate(session)
        }
        session = nil
    }

    func setBitrate(_ bitrate: Int) {
        self.bitrate = bitrate
        guard let session else { return }
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: bitrate as CFNumber)
        // Bursts up to 1.5× the average over a second, so a keyframe doesn't overshoot the uplink.
        let limits = [Double(bitrate) * 1.5 / 8, 1.0] as CFArray
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_DataRateLimits, value: limits)
    }

    func requestKeyframe() {
        lock.lock(); forceKeyframe = true; lock.unlock()
    }

    func encode(_ buffer: CVPixelBuffer, milliseconds: Int64) {
        guard let session else { return }
        lock.lock()
        let force = forceKeyframe
        forceKeyframe = false
        lock.unlock()
        let properties = force ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
        let status = VTCompressionSessionEncodeFrame(session, imageBuffer: buffer,
                                                     presentationTimeStamp: CMTime(value: milliseconds, timescale: 1000),
                                                     duration: CMTime(value: 1, timescale: CMTimeScale(fps)),
                                                     frameProperties: properties, infoFlagsOut: nil) { [weak self] status, _, sample in
            guard let self else { return }
            guard status == noErr, let sample else { self.failures += 1; return }
            self.emit(sample)
        }
        if status != noErr { failures += 1 }
    }

    private func emit(_ sample: CMSampleBuffer) {
        guard let block = CMSampleBufferGetDataBuffer(sample) else { return }
        let length = CMBlockBufferGetDataLength(block)
        var data = Data(count: length)
        let copied = data.withUnsafeMutableBytes { raw in
            CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: raw.baseAddress!)
        }
        guard copied == noErr else { return }
        var keyframe = true
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]],
           let first = attachments.first, let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool {
            keyframe = !notSync
        }
        if keyframe, let format = CMSampleBufferGetFormatDescription(sample) {
            var sets: [Data] = []
            for index in 0..<2 {
                var pointer: UnsafePointer<UInt8>?
                var size = 0
                if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: index,
                                                                      parameterSetPointerOut: &pointer,
                                                                      parameterSetSizeOut: &size, parameterSetCountOut: nil,
                                                                      nalUnitHeaderLengthOut: nil) == noErr, let pointer {
                    sets.append(Data(bytes: pointer, count: size))
                }
            }
            data = AVCC.join(sets) + data
        }
        let pts = CMSampleBufferGetPresentationTimeStamp(sample)
        let milliseconds = pts.isValid ? Int64(pts.seconds * 1000) : 0
        onFrame?(data, milliseconds, keyframe)
    }
}
#endif
