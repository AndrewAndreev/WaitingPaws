import SwiftUI
import WaitingPawsCore

/// The marks of an exit of several times on its line, «50мин - 1ч 10мин - 1ч 30мин»: 50:00 and 1:10:00 on a line that
/// ends at 1:30:00. What lies past the first mark is the extension.
struct ExitLineMarks: Equatable {
    /// The exit's earlier times, in order, each under `span`.
    let marks: [TimeInterval]
    /// The exit's time: the line's end.
    let span: TimeInterval

    init?(marks: [TimeInterval], span: TimeInterval) {
        let marks = marks.filter { $0 > 0 && $0 < span }
        guard span > 0, !marks.isEmpty else { return nil }
        self.marks = marks
        self.span = span
    }

    init?(_ exit: PlannedExit) {
        guard exit.hasMarks else { return nil }
        self.init(marks: exit.marks, span: exit.duration)
    }

    /// Where the extension begins, 0…1.
    var extensionStart: Double { marks[0] / span }

    /// «50:00», «1:10», «0:45»: a time under the line — under an hour the clock, from an hour its hours and minutes.
    static func label(_ seconds: TimeInterval) -> String {
        let total = DurationText.wholeSeconds(seconds)
        guard total >= 3600 else { return DurationText.clock(seconds) }
        return String(format: "%d:%02d", total / 3600, (total % 3600) / 60)
    }
}

/// An exit's line with its marks (the owner's pick, 2026-12-03: ticks and the extension apart, nothing else). Filled
/// to `progress` in `tint`; ahead of it, from the first mark to the end, the extension hatched in the exit's pink; a
/// short tick at each mark, brighter once passed; under the line the marks' times and the end's. `progress` nil: a
/// plan's row, nothing filled.
struct MarkedLine: View {
    var progress: Double?
    var tint: Color
    let marks: ExitLineMarks
    var height: CGFloat = 4
    var labels = true
    var track: Color = .white.opacity(0.12)
    var tick: Color = .white
    var labelColor: Color = .white.opacity(0.32)
    var passedLabelColor: Color = .white.opacity(0.62)
    var labelSize: CGFloat = 11
    /// The hatch of the extension: the exit's pink (deeper on a light Mac window).
    var extensionColor: Color = Theme.accent

    private var filled: Double { min(1, max(0, progress ?? 0)) }

    /// What the times under the line add to its height: a plain line keeps this room under it where the plan has an
    /// exit of several times, so a card is one height from exit to exit.
    static func labelRoom(_ labelSize: CGFloat = 11) -> CGFloat { labelSpacing + labelSize + 2 }
    private static let labelSpacing: CGFloat = 5

    var body: some View {
        VStack(alignment: .leading, spacing: Self.labelSpacing) {
            GeometryReader { geometry in
                let width = geometry.size.width
                ZStack(alignment: .leading) {
                    track
                    Hatch(color: extensionColor)
                        .frame(width: width * (1 - marks.extensionStart))
                        .offset(x: width * marks.extensionStart)
                    if progress != nil {
                        Capsule()
                            .fill(tint)
                            .frame(width: max(height, width * filled))
                    }
                }
                .frame(width: width, height: height)
                .clipShape(Capsule())
                // The ticks stand out of the line, above and below it (an overlay: the line keeps its height).
                .overlay(alignment: .leading) {
                    ZStack(alignment: .leading) {
                        ForEach(marks.marks, id: \.self) { mark in
                            let at = mark / marks.span
                            RoundedRectangle(cornerRadius: 1)
                                .fill(tick.opacity(progress != nil && filled >= at ? 1 : 0.55))
                                .frame(width: 2, height: height + 8)
                                .offset(x: width * at - 1)
                        }
                    }
                }
            }
            .frame(height: height)
            if labels {
                labelRow
            }
        }
        .animation(.linear(duration: 0.25), value: progress)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: (marks.marks + [marks.span]).map(ExitLineMarks.label).joined(separator: ", ")))
    }

    /// The marks' times where they lie, the end's at the right edge; one that would run into the next is left out.
    private var labelRow: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            ZStack(alignment: .topLeading) {
                ForEach(shownMarks(width: width), id: \.self) { mark in
                    label(mark).position(x: center(mark, width: width), y: labelSize / 2 + 1)
                }
                label(marks.span).frame(width: width, alignment: .trailing)
            }
        }
        .frame(height: labelSize + 2)
    }

    /// About as wide as the digits drawn («50:00», «1:10»): enough to tell when two would touch.
    private func wide(_ time: TimeInterval) -> CGFloat { CGFloat(ExitLineMarks.label(time).count) * labelSize * 0.62 }

    private func center(_ mark: TimeInterval, width: CGFloat) -> CGFloat {
        max(wide(mark) / 2, width * mark / marks.span)
    }

    private func shownMarks(width: CGFloat) -> [TimeInterval] {
        let endCenter = width - wide(marks.span) / 2
        return marks.marks.enumerated().filter { index, mark in
            let last = index + 1 == marks.marks.count
            let next = last ? marks.span : marks.marks[index + 1]
            let nextCenter = last ? endCenter : center(next, width: width)
            return nextCenter - center(mark, width: width) >= (wide(mark) + wide(next)) / 2 + 4
        }
        .map(\.element)
    }

    private func label(_ time: TimeInterval) -> some View {
        Text(verbatim: ExitLineMarks.label(time))
            .font(.system(size: labelSize, weight: .semibold, design: .rounded))
            .monospacedDigit()
            .foregroundStyle(progress != nil && filled * marks.span >= time ? passedLabelColor : labelColor)
            .lineLimit(1)
            .fixedSize()
    }
}

/// Diagonal stripes of `color`: the extension of an exit, not yet reached.
struct Hatch: View {
    var color: Color
    var spacing: CGFloat = 6

    var body: some View {
        Canvas { context, size in
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(color.opacity(0.10)))
            var stripes = Path()
            var x = -size.height
            while x < size.width + size.height {
                stripes.move(to: CGPoint(x: x, y: size.height))
                stripes.addLine(to: CGPoint(x: x + size.height, y: 0))
                x += spacing
            }
            context.stroke(stripes, with: .color(color.opacity(0.34)), lineWidth: spacing / 2)
        }
    }
}

/// How long a training takes, said once: with an exit of several times, from its shortest to its longest.
enum PlanEstimate {
    /// «≈ 25 мин» (seconds dropped from ten minutes up); with ranges «≈ 57–97 мин».
    static func minutes(_ plan: TrainingPlan) -> String {
        let low = plan.estimatedShortestDuration, high = plan.estimatedDuration
        guard low < high else { return approx(high) }
        if DurationText.wholeSeconds(low) >= 600 {
            return String(localized: "≈ \(wholeMinutes(low))–\(wholeMinutes(high)) min")
        }
        return "≈ " + DurationText.short(low) + " – " + DurationText.short(Double(wholeMinutes(high)) * 60)
    }

    /// «≈ 1 ч 37 мин» to the minute; with ranges «≈ 57 мин – 1 ч 37 мин».
    static func rounded(_ plan: TrainingPlan) -> String {
        let low = plan.estimatedShortestDuration, high = plan.estimatedDuration
        let longest = DurationText.short((high / 60).rounded() * 60)
        guard low < high else { return "≈ " + longest }
        return "≈ " + DurationText.short((low / 60).rounded() * 60) + " – " + longest
    }

    /// «≈ 28 мин» for one length (seconds dropped from ten minutes up).
    static func approx(_ seconds: TimeInterval) -> String {
        guard DurationText.wholeSeconds(seconds) >= 600 else { return "≈ " + DurationText.short(seconds) }
        return String(localized: "≈ \(wholeMinutes(seconds)) min")
    }

    private static func wholeMinutes(_ seconds: TimeInterval) -> Int {
        Int((Double(DurationText.wholeSeconds(seconds)) / 60).rounded())
    }
}

/// An exit of several times as a block on a timeline: solid to its first time, the extension after it hatched, a thin
/// tick at each time.
struct MarkedBlockFill: View {
    let marks: ExitLineMarks
    var color: Color
    var tick: Color = .white.opacity(0.85)

    var body: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let start = width * marks.extensionStart
            ZStack(alignment: .leading) {
                Rectangle().fill(color).frame(width: start)
                ZStack {
                    Rectangle().fill(color.opacity(0.22))
                    Hatch(color: color, spacing: 5)
                }
                .frame(width: max(0, width - start))
                .offset(x: start)
                ForEach(marks.marks, id: \.self) { mark in
                    Rectangle().fill(tick).frame(width: 1.5).offset(x: width * mark / marks.span - 0.75)
                }
            }
        }
        .allowsHitTesting(false)
    }
}
