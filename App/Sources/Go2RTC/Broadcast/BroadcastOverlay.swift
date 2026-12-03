#if os(macOS)
import AppKit
import CoreImage

/// What the stream shows over the camera picture: built from the training on the main actor once a second, drawn on
/// the stream's queue (only when it changed).
struct BroadcastOverlay: Equatable {
    enum Position: String, CaseIterable { case topLeft, topRight, bottomLeft, bottomRight }
    enum Size: String, CaseIterable { case small, medium, large }

    /// "Выход 3", "Перерыв", "Тренировка закончена".
    var title: String
    /// "0:54", "+0:12".
    var timer: String = ""
    /// "за дверью", "Вышли 11:38"…
    var detail: String = ""
    /// The phase colour (sRGB components): pink outside, blue in a break, green when done, orange past the plan.
    var tint: [CGFloat] = [1, 0.42, 0.62]
    /// A line under the chip (the plan), empty for none.
    var footnote: String = ""
    var position: Position = .bottomLeft
    var size: Size = .medium
}

/// Draws a `BroadcastOverlay` as a CIImage in the stream's coordinates (origin bottom-left).
final class BroadcastOverlayRenderer {
    private var cached: (BroadcastOverlay, CGSize, String, CIImage)?

    /// `notice`: a line shown even without an overlay (the camera is reconnecting…), empty for none.
    func image(_ overlay: BroadcastOverlay?, notice: String, canvas: CGSize) -> CIImage? {
        guard overlay != nil || !notice.isEmpty else { return nil }
        let key = overlay ?? BroadcastOverlay(title: "")
        if let cached, cached.0 == key, cached.1 == canvas, cached.2 == notice { return cached.3 }
        let image = draw(overlay, notice: notice, canvas: canvas)
        if let image { cached = (key, canvas, notice, image) }
        return image
    }

    private func draw(_ overlay: BroadcastOverlay?, notice: String, canvas: CGSize) -> CIImage? {
        // Sizes scale with the picture's height, so 480p and 720p look alike on the viewer's phone.
        let unit = canvas.height / 480
        let scale: CGFloat
        switch overlay?.size ?? .medium {
        case .small: scale = 0.8 * unit
        case .medium: scale = 1.0 * unit
        case .large: scale = 1.3 * unit
        }
        let margin = 14 * unit

        var layers: [(CGImage, CGPoint)] = []
        if let overlay, !overlay.title.isEmpty {
            if let chip = chip(overlay, scale: scale) {
                let w = CGFloat(chip.width), h = CGFloat(chip.height)
                // Top corners keep below the camera's own date and time (top left on Xiaomi cameras).
                let topInset = margin + 34 * unit
                let x = overlay.position == .topLeft || overlay.position == .bottomLeft ? margin : canvas.width - margin - w
                let y = overlay.position == .bottomLeft || overlay.position == .bottomRight ? margin
                    : canvas.height - topInset - h
                layers.append((chip, CGPoint(x: x, y: y)))
            }
        }
        if !notice.isEmpty, let badge = noticeBadge(notice, scale: scale) {
            let w = CGFloat(badge.width), h = CGFloat(badge.height)
            layers.append((badge, CGPoint(x: (canvas.width - w) / 2, y: (canvas.height - h) / 2)))
        }
        guard !layers.isEmpty else { return nil }
        var image: CIImage?
        for (layer, origin) in layers {
            let placed = CIImage(cgImage: layer).transformed(by: CGAffineTransform(translationX: origin.x.rounded(),
                                                                                    y: origin.y.rounded()))
            image = image.map { placed.composited(over: $0) } ?? placed
        }
        return image
    }

    private func chip(_ overlay: BroadcastOverlay, scale: CGFloat) -> CGImage? {
        let titleFont = NSFont.systemFont(ofSize: 17 * scale, weight: .semibold)
        let timerFont = NSFont.monospacedDigitSystemFont(ofSize: 26 * scale, weight: .bold)
        let detailFont = NSFont.systemFont(ofSize: 14 * scale, weight: .medium)
        let white = NSColor.white
        let dim = NSColor(white: 1, alpha: 0.72)
        let tint = NSColor(srgbRed: overlay.tint[0], green: overlay.tint[1], blue: overlay.tint[2], alpha: 1)

        let title = NSAttributedString(string: overlay.title, attributes: [.font: titleFont, .foregroundColor: white])
        let timer = NSAttributedString(string: overlay.timer, attributes: [.font: timerFont, .foregroundColor: tint])
        let detail = NSAttributedString(string: overlay.detail, attributes: [.font: detailFont, .foregroundColor: dim])
        let foot = NSAttributedString(string: overlay.footnote, attributes: [.font: detailFont, .foregroundColor: dim])

        let pad = 12 * scale
        let gap = 10 * scale
        let bar = 4 * scale
        let leftWidth = max(title.size().width, overlay.detail.isEmpty ? 0 : detail.size().width)
        let leftHeight = title.size().height + (overlay.detail.isEmpty ? 0 : detail.size().height)
        let timerSize = overlay.timer.isEmpty ? .zero : timer.size()
        let rowHeight = max(leftHeight, timerSize.height)
        let footSize = overlay.footnote.isEmpty ? .zero : foot.size()
        let contentWidth = max(bar + gap + leftWidth + (overlay.timer.isEmpty ? 0 : gap * 1.6 + timerSize.width),
                               footSize.width)
        let width = ceil(contentWidth + pad * 2)
        let height = ceil(rowHeight + pad * 2 + (overlay.footnote.isEmpty ? 0 : footSize.height + 6 * scale))

        return render(width: width, height: height) { context in
            let rect = CGRect(x: 0, y: 0, width: width, height: height)
            context.setFillColor(NSColor(white: 0.06, alpha: 0.66).cgColor)
            context.addPath(CGPath(roundedRect: rect, cornerWidth: 12 * scale, cornerHeight: 12 * scale, transform: nil))
            context.fillPath()
            // Rows from the top (AppKit drawing here is unflipped: y grows up).
            let top = height - pad
            let rowBottom = top - rowHeight
            context.setFillColor(tint.cgColor)
            context.addPath(CGPath(roundedRect: CGRect(x: pad, y: rowBottom + 2 * scale, width: bar, height: rowHeight - 4 * scale),
                                   cornerWidth: bar / 2, cornerHeight: bar / 2, transform: nil))
            context.fillPath()
            let textX = pad + bar + gap
            let leftTop = rowBottom + (rowHeight + leftHeight) / 2
            title.draw(at: CGPoint(x: textX, y: leftTop - title.size().height))
            if !overlay.detail.isEmpty {
                detail.draw(at: CGPoint(x: textX, y: leftTop - title.size().height - detail.size().height))
            }
            if !overlay.timer.isEmpty {
                timer.draw(at: CGPoint(x: textX + leftWidth + gap * 1.6, y: rowBottom + (rowHeight - timerSize.height) / 2))
            }
            if !overlay.footnote.isEmpty {
                foot.draw(at: CGPoint(x: pad, y: pad))
            }
        }
    }

    private func noticeBadge(_ text: String, scale: CGFloat) -> CGImage? {
        let font = NSFont.systemFont(ofSize: 16 * scale, weight: .semibold)
        let string = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: NSColor.white])
        let size = string.size()
        let pad = 12 * scale
        let width = ceil(size.width + pad * 2), height = ceil(size.height + pad * 1.4)
        return render(width: width, height: height) { context in
            context.setFillColor(NSColor(white: 0.06, alpha: 0.72).cgColor)
            context.addPath(CGPath(roundedRect: CGRect(x: 0, y: 0, width: width, height: height),
                                   cornerWidth: height / 2, cornerHeight: height / 2, transform: nil))
            context.fillPath()
            string.draw(at: CGPoint(x: pad, y: (height - size.height) / 2))
        }
    }

    private func render(width: CGFloat, height: CGFloat, _ body: (CGContext) -> Void) -> CGImage? {
        guard width > 0, height > 0,
              let context = CGContext(data: nil, width: Int(width), height: Int(height), bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let previous = NSGraphicsContext.current
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        body(context)
        NSGraphicsContext.current = previous
        return context.makeImage()
    }
}
#endif
