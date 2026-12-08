import Foundation

/// When to come back before the planned time, from a line such as «🟡 Если встала и пошла - входим через 2 минуты от
/// начала движения, когда сняла фокус внимания с двери» or «🟢 Если легла - входим через 30 секунд от укладки».
public struct EarlyEntry: Codable, Equatable, Hashable, Identifiable {
    /// The trainer's mark in front of the line.
    public enum Tone: String, Codable, CaseIterable {
        case yellow, green, plain
    }

    public var id: UUID
    /// What the dog does: «Встала и пошла», «Легла».
    public var event: String
    /// How long after it to come back; `nil` — right away.
    public var delay: TimeInterval?
    /// The rest of the trainer's sentence: «от начала движения, когда сняла фокус внимания с двери…», «от укладки».
    public var detail: String?
    public var tone: Tone

    public init(id: UUID = UUID(), event: String, delay: TimeInterval? = nil, detail: String? = nil, tone: Tone = .plain) {
        self.id = id
        self.event = event
        self.delay = delay
        self.detail = detail
        self.tone = tone
    }

    /// «через 2 мин» / «сразу» / «через пару минут» (`unreadDelay`).
    public var delayDescription: String {
        guard let delay, delay > 0 else { return unreadDelay ?? tr("right away", ru: "сразу") }
        return tr("in \(DurationText.short(delay))", ru: "через \(DurationText.short(delay))")
    }

    /// «встала и пошла → 2:00», «легла → 0:30», «встала → сразу»: the short form for summaries.
    public var summary: String {
        let name = event.prefix(1).lowercased() + event.dropFirst()
        guard let delay, delay > 0 else { return "\(name) → " + (unreadDelay ?? tr("right away", ru: "сразу")) }
        return "\(name) → \(DurationText.clock(delay))"
    }

    /// «через пару минут», "after she settles": the trainer's words for a time the parser couldn't read, which lead
    /// the detail. Such a condition is not «сразу». `nil` when the time is known or there is none.
    public var unreadDelay: String? {
        unreadDelayParts?.words
    }

    /// The detail to show beside the time: without `unreadDelay`, which the time shows already («через пару минут»
    /// there, «от начала движения, когда отойдёт» here). `nil` when nothing is left. The stored detail keeps the
    /// words for older builds.
    public var detailBesideTime: String? {
        guard let parts = unreadDelayParts else { return detail }
        let rest = parts.rest.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: ",;:.-–—")))
        return rest.isEmpty ? nil : rest
    }

    /// The detail split after `unreadDelay`.
    private var unreadDelayParts: (words: String, rest: Substring)? {
        guard delay == nil, let detail else { return nil }
        let range = NSRange(detail.startIndex..., in: detail)
        guard let match = Self.unreadDelayRegex.firstMatch(in: detail, range: range),
              let words = Range(match.range, in: detail) else { return nil }
        return (String(detail[words]), detail[words.upperBound...])
    }

    /// `PlanParser`'s «через», «спустя», "after", "in" (only as in "in a couple of minutes", "in several minutes",
    /// "in 15 breaths", not "in the kitchen"), up to the end of the part of the sentence or to where it says from
    /// what: «через пару минут | от начала движения», "in a few minutes | after she lies down".
    private static let unreadDelayRegex = try! NSRegularExpression(
        pattern: #"^(?:через|спустя|after|in(?=\s+(?:an?|several|few|couple|some|[0-9]+)\b))\s+(?:(?!\s(?:от|после|когда|from|after|when)\b)[^,;:])*[^,;:\s.]"#,
        options: [.caseInsensitive])

    /// The condition is about the dog standing up («встала», «встала и пошла», "stands up").
    public var isStandingUp: Bool {
        let lower = event.lowercased()
        return lower.contains("встал") || lower.contains("встав") || lower.contains("stand") || lower.contains("got up")
    }

    /// The same condition with a new id (a copy for one exit of the plan's common conditions).
    public func copy() -> EarlyEntry {
        EarlyEntry(event: event, delay: delay, detail: detail, tone: tone)
    }

    /// «Сразу»: no time to wait, and no trainer's words for one (`unreadDelay`).
    public var isRightAway: Bool {
        (delay ?? 0) <= 0 && unreadDelay == nil
    }

    /// «Встала → сразу»: come back as soon as the dog stands up, what «ИЛИ до вставания» says.
    public var isUntilStanding: Bool { isStandingUp && isRightAway }

    /// «Встала → сразу»: an exit's «ИЛИ до вставания» as a condition of its own (`TrainingPlan.foldUntilStanding`).
    public static var untilStanding: EarlyEntry {
        EarlyEntry(event: tr("Stands up", ru: "Встала"))
    }
}

/// One planned exit from the apartment.
public struct PlannedExit: Codable, Equatable, Hashable, Identifiable {
    public var id: UUID
    /// 1-based number as written in the schedule.
    public var number: Int
    /// Planned time behind the door, in seconds: the last time of a range. A change keeps `marks` under it (an
    /// editor's stepper or drag needs nothing of its own).
    public var duration: TimeInterval {
        didSet { if duration != oldValue { marks = Self.marks(marks, under: duration) } }
    }
    /// «ИЛИ до вставания» as the schedule or an older build says it. `TrainingPlan` turns it into the exit's own
    /// condition «Встала → сразу» and clears it (`foldUntilStanding`): what the exit does is in `earlyEntries`
    /// (`endsWhenStanding`). Still written, false, for the older builds that require the key.
    public var untilStanding: Bool
    /// The exit's own notes: a remark in parentheses («выйти и сразу вернуться»), the trainer's wording of the exit, the
    /// owner's own words.
    public var note: String?
    /// Explicit break after this exit. `nil` means the plan's default break.
    public var breakAfter: TimeInterval?
    /// What to do or take on the way out: «куртка», «взять ключи, звякнуть ими», «закрыть дверь на один оборот».
    public var triggers: [String]
    /// The exit's own conditions for coming back early (lines under the exit in the schedule).
    public var earlyEntries: [EarlyEntry]
    /// The plan's common conditions apply to this exit (when it has none of its own).
    public var usesCommonEarlyEntries: Bool
    /// An extra exit added after the schedule's last one: no planned time, its timer counts up.
    public var isOpen: Bool
    /// Which of the exits in the trainer's text this one is (0-based, in her order): its lines in
    /// `PlanParser.sourceLines` carry the same `exitIndex`, whatever number a reorder gives it. nil for an exit added
    /// by hand and for plans from builds before it.
    public var sourceIndex: Int?
    /// The earlier times of a range «50мин - 1ч 10мин - 1ч 30мин» (50:00 and 1:10:00), each under `duration`, which is
    /// the last one: the line of the exit gets a mark at each, and what lies past the first is the extension, drawn
    /// apart; the number counts up from the start of the exit. Empty for an exit of one time. Builds before it don't
    /// know the key and see an exit of `duration`.
    public var marks: [TimeInterval]

    public init(id: UUID = UUID(),
                number: Int,
                duration: TimeInterval,
                untilStanding: Bool = false,
                note: String? = nil,
                breakAfter: TimeInterval? = nil,
                triggers: [String] = [],
                earlyEntries: [EarlyEntry] = [],
                usesCommonEarlyEntries: Bool = true,
                isOpen: Bool = false,
                sourceIndex: Int? = nil,
                marks: [TimeInterval] = []) {
        self.id = id
        self.number = number
        self.duration = duration
        self.untilStanding = untilStanding
        self.note = note
        self.breakAfter = breakAfter
        self.triggers = triggers
        self.earlyEntries = earlyEntries
        self.usesCommonEarlyEntries = usesCommonEarlyEntries
        self.isOpen = isOpen
        self.sourceIndex = sourceIndex
        self.marks = Self.marks(marks, under: duration)
    }

    private enum CodingKeys: String, CodingKey {
        case id, number, duration, untilStanding, note, breakAfter, triggers, earlyEntries, usesCommonEarlyEntries, isOpen
        case sourceIndex, marks
    }

    /// Plans from builds before triggers and conditions decode with none of their own.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(UUID.self, forKey: .id)
        number = try container.decode(Int.self, forKey: .number)
        duration = try container.decode(TimeInterval.self, forKey: .duration)
        untilStanding = try container.decode(Bool.self, forKey: .untilStanding)
        note = try container.decodeIfPresent(String.self, forKey: .note)
        breakAfter = try container.decodeIfPresent(TimeInterval.self, forKey: .breakAfter)
        triggers = try container.decodeIfPresent([String].self, forKey: .triggers) ?? []
        earlyEntries = try container.decodeIfPresent([EarlyEntry].self, forKey: .earlyEntries) ?? []
        usesCommonEarlyEntries = try container.decodeIfPresent(Bool.self, forKey: .usesCommonEarlyEntries) ?? true
        isOpen = try container.decodeIfPresent(Bool.self, forKey: .isOpen) ?? false
        sourceIndex = try container.decodeIfPresent(Int.self, forKey: .sourceIndex)
        marks = Self.marks(try container.decodeIfPresent([TimeInterval].self, forKey: .marks) ?? [], under: duration)
    }

    /// An exit of one time leaves the key out: its plan reads as before in every build.
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encode(number, forKey: .number)
        try container.encode(duration, forKey: .duration)
        try container.encode(untilStanding, forKey: .untilStanding)
        try container.encodeIfPresent(note, forKey: .note)
        try container.encodeIfPresent(breakAfter, forKey: .breakAfter)
        try container.encode(triggers, forKey: .triggers)
        try container.encode(earlyEntries, forKey: .earlyEntries)
        try container.encode(usesCommonEarlyEntries, forKey: .usesCommonEarlyEntries)
        try container.encode(isOpen, forKey: .isOpen)
        try container.encodeIfPresent(sourceIndex, forKey: .sourceIndex)
        if !marks.isEmpty { try container.encode(marks, forKey: .marks) }
    }

    /// Marks in order, each above zero and under `duration`, once.
    static func marks(_ marks: [TimeInterval], under duration: TimeInterval) -> [TimeInterval] {
        Array(Set(marks.filter { $0.isFinite && $0 > 0 && $0 < duration })).sorted()
    }

    /// The exit is a range of times («50 мин – 1 ч 30 мин»): its number counts up, its line has marks.
    public var hasMarks: Bool { !marks.isEmpty && !isOpen }

    /// Where the extension begins: the first time of a range, else the exit's time.
    public var shortest: TimeInterval { hasMarks ? marks[0] : duration }

    /// The extra exit «Ещё выход» starts after the schedule's last one.
    public static func open(number: Int) -> PlannedExit {
        PlannedExit(number: number, duration: 0, isOpen: true)
    }

    /// The exit's own conditions say to come back as soon as the dog stands up («Встала → сразу»): «… или до
    /// вставания» after its time, the * in the history.
    public var endsWhenStanding: Bool {
        untilStanding || earlyEntries.contains(where: \.isUntilStanding)
    }

    /// «45 секунд + куртка + ключ ИЛИ до вставания»: the «ИЛИ до вставания» after the last trigger is the exit's
    /// (`untilStanding`), not a part of the trigger «ключ». Older builds kept the trigger «ключ ИЛИ до вставания»;
    /// `TrainingPlan.foldUntilStanding` takes it out of their plans too.
    mutating func takeUntilStandingOutOfTriggers() {
        var found = false
        triggers = triggers.compactMap { trigger in
            guard let before = PlanParser.triggerBeforeUntilStanding(trigger) else { return trigger }
            found = true
            return before.isEmpty ? nil : before
        }
        if found { untilStanding = true }
    }

    /// Human readable planned duration, e.g. "30 с или до вставания" / "30 s or until the dog stands",
    /// «50 мин – 1 ч 30 мин» for a range.
    public var durationDescription: String {
        if isOpen { return Self.openText }
        var text = timeText
        if endsWhenStanding { text += " " + Self.untilStandingText }
        return text
    }

    /// «2 мин», «50 мин – 1 ч 30 мин»: the time alone, from the first time of a range to its last.
    public var timeText: String {
        Self.timeText(duration, marks: hasMarks ? marks : [])
    }

    /// «5с», «50м–90м»: the time on a chip of the exits' strip.
    public var compactTimeText: String {
        hasMarks ? DurationText.compact(marks[0]) + "–" + DurationText.compact(duration) : DurationText.compact(duration)
    }

    /// The time of a range from its first time to its last («50 мин – 1 ч 30 мин»), or the one time.
    public static func timeText(_ duration: TimeInterval, marks: [TimeInterval]) -> String {
        guard let first = marks.first else { return DurationText.short(duration) }
        return DurationText.short(first) + " – " + DurationText.short(duration)
    }

    /// The note with something in it.
    public var noteText: String? {
        guard let note = note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty else { return nil }
        return note
    }

    /// "или до вставания": come back as soon as the dog stands up.
    public static var untilStandingText: String { tr("or until the dog stands", ru: "или до вставания") }

    /// An extra exit's time: «без времени».
    public static var openText: String { tr("no set time", ru: "без времени") }
}

/// A parsed (and possibly hand-corrected) training schedule.
public struct TrainingPlan: Codable, Equatable, Hashable, Identifiable {
    public static let defaultBreakDuration: TimeInterval = 120
    /// Title of a schedule without a header line.
    public static var defaultTitle: String { tr("Training", ru: "Тренировка") }

    public var id: UUID
    public var title: String
    public var trainers: String
    public var date: Date?
    public var notes: [String]
    public var defaultBreak: TimeInterval
    public var exits: [PlannedExit]
    public var rawText: String
    /// Conditions for coming back early written once for the whole training (after or before the exits).
    public var commonEarlyEntries: [EarlyEntry]

    public init(id: UUID = UUID(),
                title: String = TrainingPlan.defaultTitle,
                trainers: String = "",
                date: Date? = nil,
                notes: [String] = [],
                defaultBreak: TimeInterval = TrainingPlan.defaultBreakDuration,
                exits: [PlannedExit] = [],
                rawText: String = "",
                commonEarlyEntries: [EarlyEntry] = []) {
        self.id = id
        self.title = title
        self.trainers = trainers
        self.date = date
        self.notes = notes
        self.defaultBreak = defaultBreak
        self.exits = exits
        self.rawText = rawText
        self.commonEarlyEntries = commonEarlyEntries
        foldUntilStanding()
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, trainers, date, notes, defaultBreak, exits, rawText, commonEarlyEntries
    }

    /// A plan from a build before conditions keeps «🟡 Если встала - входим через 15 секунд» among its notes: such
    /// notes become its common conditions.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(UUID.self, forKey: .id)
        title = try container.decode(String.self, forKey: .title)
        trainers = try container.decode(String.self, forKey: .trainers)
        date = try container.decodeIfPresent(Date.self, forKey: .date)
        notes = try container.decode([String].self, forKey: .notes)
        defaultBreak = try container.decode(TimeInterval.self, forKey: .defaultBreak)
        exits = try container.decode([PlannedExit].self, forKey: .exits)
        rawText = try container.decode(String.self, forKey: .rawText)
        if let entries = try container.decodeIfPresent([EarlyEntry].self, forKey: .commonEarlyEntries) {
            commonEarlyEntries = entries
        } else {
            commonEarlyEntries = notes.compactMap { PlanParser.parseEarlyEntry($0) }
            notes.removeAll { PlanParser.parseEarlyEntry($0) != nil }
        }
        foldUntilStanding()
    }

    /// Break that follows the exit at `index` (falls back to the default break).
    public func breakAfter(exitAt index: Int) -> TimeInterval {
        guard exits.indices.contains(index) else { return defaultBreak }
        return exits[index].breakAfter ?? defaultBreak
    }

    /// Sum of planned exits and the breaks between them (the last break is excluded).
    public var estimatedDuration: TimeInterval {
        guard !exits.isEmpty else { return 0 }
        var total: TimeInterval = 0
        for (index, exit) in exits.enumerated() {
            total += exit.duration
            if index < exits.count - 1 { total += breakAfter(exitAt: index) }
        }
        return total
    }

    /// `estimatedDuration` with every range at its first time: the shortest the training may be. The same as it
    /// without ranges.
    public var estimatedShortestDuration: TimeInterval {
        exits.reduce(estimatedDuration) { $0 - ($1.duration - $1.shortest) }
    }

    /// Some exit has several times: its line shows them (and the room for them is kept under the others' lines).
    public var hasExitMarks: Bool { exits.contains(where: \.hasMarks) }

    public var isValid: Bool { !exits.isEmpty }

    // MARK: - Conditions for coming back early

    /// Conditions that apply to `exit`: its own, or the plan's common ones when it has none and they apply to it.
    public func earlyEntries(of exit: PlannedExit) -> [EarlyEntry] {
        exit.earlyEntries.isEmpty && exit.usesCommonEarlyEntries ? commonEarlyEntries : exit.earlyEntries
    }

    /// «ИЛИ до вставания» of the schedule or of an older build becomes the exit's own «Встала → сразу»:
    /// - The lines under the exit keep the word when one of them is about standing up («встала и пошла → 1:00»
    ///   says what standing up means for this exit); otherwise «Встала → сразу» goes in front of them.
    /// - Over the training's common conditions the exit's word wins: it gets «Встала → сразу» and a copy of the common
    ///   ones without those about standing up («встала и пошла → 4:00» never comes after «встала → сразу»; the two
    ///   together were a contradiction on the screen). Common ones that already say «встала → сразу» stay common.
    public mutating func foldUntilStanding() {
        for index in exits.indices {
            exits[index].takeUntilStandingOutOfTriggers()
        }
        for index in exits.indices where exits[index].untilStanding {
            exits[index].untilStanding = false
            let exit = exits[index]
            if !exit.earlyEntries.isEmpty {
                if !exit.earlyEntries.contains(where: \.isStandingUp) {
                    exits[index].earlyEntries.insert(.untilStanding, at: 0)
                }
                continue
            }
            let common = exit.usesCommonEarlyEntries ? commonEarlyEntries : []
            if common.contains(where: \.isUntilStanding) { continue }
            exits[index].earlyEntries = [.untilStanding] + common.filter { !$0.isStandingUp }.map { $0.copy() }
            exits[index].usesCommonEarlyEntries = false
        }
    }

    /// The exit may end before its planned time — the 🏃 on its chip in the exit strip: a condition that comes sooner
    /// than the plan does («встала → сразу»; «встала → 4:00» on an 8-minute exit, while on a 15-second one it never
    /// comes). A time the parser couldn't read counts; an extra exit without a plan takes any condition.
    public func canEndEarly(_ exit: PlannedExit) -> Bool {
        earlyEntries(of: exit).contains { entry in
            guard let delay = entry.delay, !exit.isOpen else { return true }
            return delay < exit.duration
        }
    }

    /// `exit` shows the plan's common conditions (none of its own).
    public func usesCommonEarlyEntries(_ exit: PlannedExit) -> Bool {
        exit.earlyEntries.isEmpty && exit.usesCommonEarlyEntries && !commonEarlyEntries.isEmpty
    }

    /// Which exits get the common conditions: all of them or those of at least a minute. Exits with their own
    /// conditions keep them.
    public enum CommonEntriesScope: String, Codable, CaseIterable {
        case all, long

        /// «К длинным»: an exit this long or longer.
        public static let longExit: TimeInterval = 60

        /// «Ещё выход» has no planned time: its timer counts up, so it is a long one.
        func includes(_ exit: PlannedExit) -> Bool {
            self == .all || exit.isOpen || exit.duration >= Self.longExit
        }
    }

    /// The scope the exits now follow; `nil` when they were picked one by one. When both fit (no exit under a minute
    /// follows the common conditions or not), «к длинным»: the parser's default, and an exit added later keeps it.
    public var commonEntriesScope: CommonEntriesScope? {
        let candidates = exits.filter(\.earlyEntries.isEmpty)
        return [CommonEntriesScope.long, .all].first { scope in
            candidates.allSatisfy { $0.usesCommonEarlyEntries == scope.includes($0) }
        }
    }

    /// This plan, an edit of `old`, with the exits still following `old`'s scope: a new exit or one with a new time
    /// gets the common conditions as «ко всем» / «к длинным» says (a 45-second exit stretched to 2 minutes gets them
    /// under «к длинным»). The switches flipped one by one stay, and under «Выбрать» nothing changes.
    public func keepingCommonEntriesScope(from old: TrainingPlan) -> TrainingPlan {
        guard let scope = old.commonEntriesScope else { return self }
        let durations = Dictionary(old.exits.map { ($0.id, $0.duration) }, uniquingKeysWith: { first, _ in first })
        var plan = self
        for index in plan.exits.indices where plan.exits[index].earlyEntries.isEmpty
            && durations[plan.exits[index].id] != plan.exits[index].duration {
            plan.exits[index].usesCommonEarlyEntries = scope.includes(plan.exits[index])
        }
        return plan
    }

    public mutating func applyCommonEarlyEntries(to scope: CommonEntriesScope) {
        for index in exits.indices where exits[index].earlyEntries.isEmpty {
            exits[index].usesCommonEarlyEntries = scope.includes(exits[index])
        }
    }

    /// Turns the common conditions `exit` shows into its own, so they can be changed for this exit alone.
    public mutating func detachEarlyEntries(ofExitAt index: Int) {
        guard exits.indices.contains(index), usesCommonEarlyEntries(exits[index]) else { return }
        exits[index].earlyEntries = commonEarlyEntries.map { $0.copy() }
        exits[index].usesCommonEarlyEntries = false
    }

    // MARK: - Rules for the whole training

    /// «🚩 Если залаяла, завыла - ни в коем случае не входить, ждём…»: when NOT to come in.
    public struct Rule: Equatable, Hashable {
        /// «Залаяла, завыла».
        public var title: String
        /// «ни в коем случае не входить, ждём когда станет чуть спокойнее…».
        public var detail: String
        public var text: String
    }

    /// «🔖 Фальстарт: если пошла к двери в первые 20 секунд длинного выхода…»: how long into an exit a return still
    /// counts as a false start. `nil` when the schedule doesn't say (`falseStartButtonWindow` then).
    public var falseStartWindow: TimeInterval? {
        for note in notes where PlanParser.isFalseStartRule(PlanParser.stripDecorations(note).lowercased()) {
            let range = NSRange(note.startIndex..., in: note)
            guard let match = Self.firstSecondsRegex.firstMatch(in: note, range: range),
                  let timeRange = Range(match.range(at: 1), in: note),
                  let window = DurationText.sumOfUnits(in: String(note[timeRange])), window > 0 else { continue }
            return window
        }
        return nil
    }

    /// How long into an exit «Фальстарт» stays on screen: the trainer's window, else `defaultFalseStartWindow`.
    public var falseStartButtonWindow: TimeInterval { falseStartWindow ?? Self.defaultFalseStartWindow }

    /// Without the trainer's rule: 20 seconds, the trainer's own number where the rule is written. A button that stood
    /// the whole exit in the schedules without it looked broken beside the one that folded away in those with it
    /// (2026-11-20).
    public static let defaultFalseStartWindow: TimeInterval = 20

    /// «в первые 20 секунд», «в течение первых 30 секунд», "in the first 20 seconds".
    private static let firstSecondsRegex = try! NSRegularExpression(
        pattern: #"(?:перв\p{L}*|first)\s+(\d+(?:[.,]\d+)?\s*\p{L}+)"#, options: [.caseInsensitive])

    /// The note that says when not to come in: the trainer's 🚩 rule (the parser keeps the flag on the note), else the
    /// first note whose words say so. Her other 🚩 notes («🚩 Если всё супер спокойно… - продлеваем до 40 минут») are
    /// not it: plans saved with them read right too, as this looks at the words.
    public var doNotEnterRule: Rule? {
        guard let note = notes.first(where: { PlanParser.hasMark($0, "🚩") && PlanParser.isDoNotEnterRule($0) })
                ?? notes.first(where: PlanParser.isDoNotEnterRule)
        else { return nil }
        return Self.rule(note)
    }

    /// The rule a note says, «🚩 Если залаяла - ждём, входим когда молчала 30 секунд» → «Залаяла», 30 s of quiet; nil when
    /// it says no rule.
    public static func doNotEnterRule(in note: String) -> Rule? {
        PlanParser.isDoNotEnterRule(note) ? rule(note) : nil
    }

    private static func rule(_ note: String) -> Rule {
        let (title, detail) = PlanParser.splitCondition(note)
        return Rule(title: title ?? tr("Do not come in", ru: "Не входить"), detail: detail, text: note)
    }

    /// What an edit changed, for the session log: "перерывы 2 мин → 3 мин", "выход 4: 45 с → 1 мин",
    /// "перерыв после выхода 5: 2 мин → 5 мин", "добавлен выход 6 — 30 с", "убран выход 7". Exits are matched by id.
    public func changes(from old: TrainingPlan) -> [String] {
        var changes: [String] = []
        if defaultBreak != old.defaultBreak {
            changes.append(tr("breaks \(DurationText.short(old.defaultBreak)) → \(DurationText.short(defaultBreak))",
                              ru: "перерывы \(DurationText.short(old.defaultBreak)) → \(DurationText.short(defaultBreak))"))
        }
        for (index, exit) in exits.enumerated() {
            guard let oldIndex = old.exits.firstIndex(where: { $0.id == exit.id }) else {
                changes.append(tr("exit \(exit.number) added — \(exit.durationDescription)",
                                  ru: "добавлен выход \(exit.number) — \(exit.durationDescription)"))
                continue
            }
            let was = old.exits[oldIndex]
            // «или до вставания» is a condition now: «ранний вход» below says it changed.
            if was.duration != exit.duration || was.marks != exit.marks {
                changes.append(tr("exit \(exit.number): \(was.durationDescription) → \(exit.durationDescription)",
                                  ru: "выход \(exit.number): \(was.durationDescription) → \(exit.durationDescription)"))
            }
            if was.triggers != exit.triggers {
                changes.append(tr("exit \(exit.number): triggers", ru: "выход \(exit.number): триггеры"))
            }
            if old.earlyEntries(of: was) != earlyEntries(of: exit) {
                changes.append(tr("exit \(exit.number): coming back early", ru: "выход \(exit.number): ранний вход"))
            }
            if was.noteText != exit.noteText {
                changes.append(tr("exit \(exit.number): note", ru: "выход \(exit.number): заметка"))
            }
            // Own breaks only: a new common break is already said above.
            let before = old.breakAfter(exitAt: oldIndex), after = breakAfter(exitAt: index)
            if (was.breakAfter != nil || exit.breakAfter != nil), before != after, index < exits.count - 1 {
                changes.append(tr("break after exit \(exit.number): \(DurationText.short(before)) → \(DurationText.short(after))",
                                  ru: "перерыв после выхода \(exit.number): \(DurationText.short(before)) → \(DurationText.short(after))"))
            }
        }
        for exit in old.exits where !exits.contains(where: { $0.id == exit.id }) {
            changes.append(tr("exit \(exit.number) removed", ru: "убран выход \(exit.number)"))
        }
        return changes
    }

    /// Rewrites exit numbers to 1…n in order.
    public mutating func renumber() {
        for index in exits.indices { exits[index].number = index + 1 }
    }

    /// Short label used in lists, e.g. "05.10.2026 · Тренировка на понедельник".
    public var displayTitle: String {
        let trimmed = title.trimmingCharacters(in: .whitespaces)
        if let date {
            return "\(Self.dateFormatter.string(from: date)) · \(trimmed)"
        }
        return trimmed
    }

    /// What a training's video is sent with: the schedule's first line as the trainer wrote it ("🐹 Тренировка на
    /// понедельник - Андрей - 16.11.2026"), so the trainer sees which schedule it was. A schedule without such a
    /// line (no title of its own) gets one made of its parts: "Тренировка - Андрей - 16.11.2026".
    public var shareTitle: String {
        let name = title.trimmingCharacters(in: .whitespaces)
        if name != Self.defaultTitle,
           let first = rawText.split(whereSeparator: \.isNewline).lazy
            .map({ $0.trimmingCharacters(in: .whitespaces) }).first(where: { !$0.isEmpty }),
           first.contains(name) {
            return first
        }
        let trainerNames = trainers.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: " · ", with: "/")
        return ([name.isEmpty ? Self.defaultTitle : name, trainerNames] + [date.map { Self.dateFormatter.string(from: $0) } ?? ""])
            .filter { !$0.isEmpty }
            .joined(separator: " - ")
    }

    /// The schedule's date: "05.10.2026" / "10/5/2026".
    public static var dateFormatter: DateFormatter {
        CoreLanguage.current == .ru ? ruDateFormatter : enDateFormatter
    }
    private static let ruDateFormatter = CoreLanguage.ru.dateFormatter("ddMMyyyy")
    private static let enDateFormatter = CoreLanguage.en.dateFormatter("ddMMyyyy")
}
