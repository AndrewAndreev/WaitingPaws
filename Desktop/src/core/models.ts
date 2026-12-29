// Port of Models/TrainingPlan.swift.
//
// Models are plain, immutable-by-convention objects (safe to put in a React store or send over IPC);
// the functions Swift has as members live in companion objects of the same name
// (`TrainingPlan.breakAfter(plan, index)` for `plan.breakAfter(exitAt: index)`).

import {
  type DateEncoding,
  DecodingError,
  type JSONObject,
  ObjectReader,
  compact,
  deepEqual,
  encodeDate,
  expectNumber,
  expectString,
  newUUID,
  sameUUID,
} from './codable'
import { DurationText } from './durationText'
import { formatDate, tr } from './localization'
import { PlanParser } from './planParser'
import { trimWhitespaces, trimWhitespacesAnd, trimWhitespacesAndNewlines } from './text'

/** The trainer's mark in front of a condition line (`EarlyEntry.Tone`). */
export type EarlyEntryTone = 'yellow' | 'green' | 'plain'

const tones: readonly EarlyEntryTone[] = ['yellow', 'green', 'plain']

/** ICU's `\b` after a letter or a digit. */
const wordEnd = '(?![\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\u200C\\u200D])'

/**
 * `PlanParser`'s «через», «спустя», "after", "in" (only as in "in a couple of minutes", "in several minutes", "in 15
 * breaths", not "in the kitchen"), up to the end of the part of the sentence or to where it says from what: «через
 * пару минут | от начала движения», "in a few minutes | after she lies down" (`EarlyEntry.unreadDelayRegex`).
 */
const unreadDelayRegex = new RegExp(
  `^(?:через|спустя|after|in(?=\\s+(?:an?|several|few|couple|some|[0-9]+)${wordEnd}))\\s+` +
    `(?:(?!\\s(?:от|после|когда|from|after|when)${wordEnd})[^,;:])*[^,;:\\s.]`,
  'iu',
)

/** «в первые 20 секунд», «в течение первых 30 секунд», "in the first 20 seconds" (`TrainingPlan.firstSecondsRegex`). */
const firstSecondsRegex = /(?:перв\p{L}*|first)\s+(\d+(?:[.,]\d+)?\s*\p{L}+)/iu

/**
 * When to come back before the planned time, from a line such as «🟡 Если встала и пошла - входим через 2 минуты от
 * начала движения, когда сняла фокус внимания с двери» or «🟢 Если легла - входим через 30 секунд от укладки».
 */
export interface EarlyEntry {
  id: string
  /** What the dog does: «Встала и пошла», «Легла». */
  event: string
  /** How long after it to come back, in seconds; `null` — right away. */
  delay: number | null
  /** The rest of the trainer's sentence: «от начала движения, когда сняла фокус внимания с двери…», «от укладки». */
  detail: string | null
  tone: EarlyEntryTone
}

export const EarlyEntry = {
  make(fields: Pick<EarlyEntry, 'event'> & Partial<EarlyEntry>): EarlyEntry {
    return {
      id: fields.id ?? newUUID(),
      event: fields.event,
      delay: fields.delay ?? null,
      detail: fields.detail ?? null,
      tone: fields.tone ?? 'plain',
    }
  },

  /** «через 2 мин» / «сразу» / «через пару минут» (`unreadDelay`). */
  delayDescription(entry: EarlyEntry): string {
    if (entry.delay === null || entry.delay <= 0) return EarlyEntry.unreadDelay(entry) ?? tr('right away', 'сразу')
    const text = DurationText.short(entry.delay)
    return tr(`in ${text}`, `через ${text}`)
  },

  /** «встала и пошла → 2:00», «легла → 0:30», «встала → сразу»: the short form for summaries. */
  summary(entry: EarlyEntry): string {
    const [first = '', ...rest] = Array.from(entry.event)
    const name = first.toLowerCase() + rest.join('')
    if (entry.delay === null || entry.delay <= 0) return `${name} → ` + (EarlyEntry.unreadDelay(entry) ?? tr('right away', 'сразу'))
    return `${name} → ${DurationText.clock(entry.delay)}`
  },

  /**
   * «через пару минут», "after she settles": the trainer's words for a time the parser couldn't read, which lead the
   * detail. Such a condition is not «сразу». `null` when the time is known or there is none.
   */
  unreadDelay(entry: EarlyEntry): string | null {
    if (entry.delay !== null || entry.detail === null) return null
    return unreadDelayRegex.exec(entry.detail)?.[0] ?? null
  },

  /**
   * The detail to show beside the time: without `unreadDelay`, which the time shows already («через пару минут»
   * there, «от начала движения, когда отойдёт» here). `null` when nothing is left. The stored detail keeps the words
   * for older builds.
   */
  detailBesideTime(entry: EarlyEntry): string | null {
    const words = EarlyEntry.unreadDelay(entry)
    if (words === null || entry.detail === null) return entry.detail
    const rest = trimWhitespacesAnd(entry.detail.slice(words.length), ',;:.-–—')
    return rest === '' ? null : rest
  },

  /** The condition is about the dog standing up («встала», «встала и пошла», "stands up"). */
  isStandingUp(entry: EarlyEntry): boolean {
    const lower = entry.event.toLowerCase()
    return lower.includes('встал') || lower.includes('встав') || lower.includes('stand') || lower.includes('got up')
  },

  /** The same condition with a new id (a copy for one exit of the plan's common conditions). */
  copy(entry: EarlyEntry): EarlyEntry {
    return { ...entry, id: newUUID() }
  },

  /** «Сразу»: no time to wait, and no trainer's words for one (`unreadDelay`). */
  isRightAway(entry: EarlyEntry): boolean {
    return (entry.delay ?? 0) <= 0 && EarlyEntry.unreadDelay(entry) === null
  },

  /** «Встала → сразу»: come back as soon as the dog stands up, what «ИЛИ до вставания» says. */
  isUntilStanding(entry: EarlyEntry): boolean {
    return EarlyEntry.isStandingUp(entry) && EarlyEntry.isRightAway(entry)
  },

  /** «Встала → сразу»: an exit's «ИЛИ до вставания» as a condition of its own (`TrainingPlan.foldUntilStanding`). */
  untilStanding(): EarlyEntry {
    return EarlyEntry.make({ event: tr('Stands up', 'Встала') })
  },

  encode(entry: EarlyEntry): JSONObject {
    return compact({ id: entry.id, event: entry.event, delay: entry.delay, detail: entry.detail, tone: entry.tone })
  },

  decode(value: unknown, path = ''): EarlyEntry {
    const json = new ObjectReader(value, path)
    return {
      id: json.uuid('id'),
      event: json.string('event'),
      delay: json.optionalNumber('delay'),
      detail: json.optionalString('detail'),
      tone: json.required('tone', (item, itemPath) => {
        const tone = expectString(item, itemPath)
        if (!(tones as readonly string[]).includes(tone)) throw new DecodingError(itemPath, `unknown tone ${tone}`)
        return tone as EarlyEntryTone
      }),
    }
  },
}

/** One planned exit from the apartment. */
export interface PlannedExit {
  id: string
  /** 1-based number as written in the schedule. */
  number: number
  /**
   * Planned time behind the door, in seconds: the last time of a range. A change keeps `marks` under it: change it
   * with `PlannedExit.updated` / `withDuration` (Swift's `didSet`), not with a bare spread.
   */
  duration: number
  /**
   * «ИЛИ до вставания» as the schedule or an older build says it. `TrainingPlan` turns it into the exit's own
   * condition «Встала → сразу» and clears it (`foldUntilStanding`): what the exit does is in `earlyEntries`
   * (`endsWhenStanding`). Still written, false, for the older builds that require the key.
   */
  untilStanding: boolean
  /**
   * The exit's own notes: a remark in parentheses («выйти и сразу вернуться»), the trainer's wording of the exit, the
   * owner's own words.
   */
  note: string | null
  /** Explicit break after this exit, in seconds. `null` means the plan's default break. */
  breakAfter: number | null
  /** What to do or take on the way out: «куртка», «взять ключи, звякнуть ими», «закрыть дверь на один оборот». */
  triggers: string[]
  /** The exit's own conditions for coming back early (lines under the exit in the schedule). */
  earlyEntries: EarlyEntry[]
  /** The plan's common conditions apply to this exit (when it has none of its own). */
  usesCommonEarlyEntries: boolean
  /** An extra exit added after the schedule's last one: no planned time, its timer counts up. */
  isOpen: boolean
  /**
   * The earlier times of a range «50мин - 1ч 10мин - 1ч 30мин» (50:00 and 1:10:00), each under `duration`, which is
   * the last one: the line of the exit gets a mark at each, and what lies past the first is the extension, drawn
   * apart; the number counts up from the start of the exit. Empty for an exit of one time. Builds before it don't
   * know the key and see an exit of `duration`.
   */
  marks: number[]
  /**
   * Which exit of the trainer's text this is (0-based, the parser's order), kept through a reorder; null for an exit
   * added by hand and in plans from builds before it.
   */
  sourceIndex: number | null
}

export const PlannedExit = {
  make(fields: Pick<PlannedExit, 'number' | 'duration'> & Partial<PlannedExit>): PlannedExit {
    return {
      id: fields.id ?? newUUID(),
      number: fields.number,
      duration: fields.duration,
      untilStanding: fields.untilStanding ?? false,
      note: fields.note ?? null,
      breakAfter: fields.breakAfter ?? null,
      triggers: fields.triggers ?? [],
      earlyEntries: fields.earlyEntries ?? [],
      usesCommonEarlyEntries: fields.usesCommonEarlyEntries ?? true,
      isOpen: fields.isOpen ?? false,
      marks: PlannedExit.marksUnder(fields.marks ?? [], fields.duration),
      sourceIndex: fields.sourceIndex ?? null,
    }
  },

  /** The extra exit «Ещё выход» starts after the schedule's last one. */
  open(number: number): PlannedExit {
    return PlannedExit.make({ number, duration: 0, isOpen: true })
  },

  /** Marks in order, each above zero and under `duration`, once (`PlannedExit.marks(_:under:)`). */
  marksUnder(marks: readonly number[], duration: number): number[] {
    return [...new Set(marks.filter((mark) => Number.isFinite(mark) && mark > 0 && mark < duration))].sort((a, b) => a - b)
  },

  /**
   * `exit` with `patch` applied. A new duration keeps the marks under it (what Swift's `didSet` on `duration` does):
   * every edit of an exit's time goes through here (the table's popover, the timelines' drags and typing).
   */
  updated(exit: PlannedExit, patch: Partial<Omit<PlannedExit, 'id'>>): PlannedExit {
    const next: PlannedExit = { ...exit, ...patch }
    if (next.duration !== exit.duration || patch.marks !== undefined) {
      next.marks = PlannedExit.marksUnder(next.marks ?? [], next.duration)
    }
    return next
  },

  /** `exit` at a new time, its marks kept under it. */
  withDuration(exit: PlannedExit, duration: number): PlannedExit {
    return PlannedExit.updated(exit, { duration })
  },

  /** The exit is a range of times («50 мин – 1 ч 30 мин»): its number counts up, its line has marks. */
  hasMarks(exit: PlannedExit): boolean {
    // `?? []`: a plan object from before the key (never through the codecs) has none.
    return (exit.marks ?? []).length > 0 && !exit.isOpen
  },

  /** Where the extension begins: the first time of a range, else the exit's time. */
  shortest(exit: PlannedExit): number {
    return PlannedExit.hasMarks(exit) ? exit.marks[0] : exit.duration
  },

  /**
   * The exit's own conditions say to come back as soon as the dog stands up («Встала → сразу»): «… или до вставания»
   * after its time, the * in the history.
   */
  endsWhenStanding(exit: PlannedExit): boolean {
    return exit.untilStanding || exit.earlyEntries.some(EarlyEntry.isUntilStanding)
  },

  /**
   * «45 секунд + куртка + ключ ИЛИ до вставания»: the «ИЛИ до вставания» after the last trigger is the exit's
   * (`untilStanding`), not a part of the trigger «ключ». Older builds kept the trigger «ключ ИЛИ до вставания»;
   * `TrainingPlan.foldUntilStanding` takes it out of their plans too.
   */
  takeUntilStandingOutOfTriggers(exit: PlannedExit): PlannedExit {
    let found = false
    const triggers = exit.triggers.flatMap((trigger) => {
      const before = PlanParser.triggerBeforeUntilStanding(trigger)
      if (before === null) return [trigger]
      found = true
      return before === '' ? [] : [before]
    })
    return found ? { ...exit, triggers, untilStanding: true } : exit
  },

  /**
   * Human readable planned duration, e.g. "30 с или до вставания" / "30 s or until the dog stands", «50 мин – 1 ч 30
   * мин» for a range.
   */
  durationDescription(exit: PlannedExit): string {
    if (exit.isOpen) return PlannedExit.openText()
    let text = PlannedExit.timeText(exit)
    if (PlannedExit.endsWhenStanding(exit)) text += ' ' + PlannedExit.untilStandingText()
    return text
  },

  /** «2 мин», «50 мин – 1 ч 30 мин»: the time alone, from the first time of a range to its last. */
  timeText(exit: PlannedExit): string {
    return PlannedExit.rangeText(exit.duration, PlannedExit.hasMarks(exit) ? exit.marks : [])
  },

  /** «5с», «50м–90м»: the time on a chip of the exits' strip. */
  compactTimeText(exit: PlannedExit): string {
    return PlannedExit.hasMarks(exit)
      ? DurationText.compact(exit.marks[0]) + '–' + DurationText.compact(exit.duration)
      : DurationText.compact(exit.duration)
  },

  /**
   * The time of a range from its first time to its last («50 мин – 1 ч 30 мин»), or the one time (Swift's static
   * `PlannedExit.timeText(_:marks:)`).
   */
  rangeText(duration: number, marks: readonly number[]): string {
    const first = marks[0]
    if (first === undefined) return DurationText.short(duration)
    return DurationText.short(first) + ' – ' + DurationText.short(duration)
  },

  /** The note with something in it. */
  noteText(exit: PlannedExit): string | null {
    const note = exit.note === null ? '' : trimWhitespacesAndNewlines(exit.note)
    return note === '' ? null : note
  },

  /** "или до вставания": come back as soon as the dog stands up. */
  untilStandingText(): string {
    return tr('or until the dog stands', 'или до вставания')
  },

  /** An extra exit's time: «без времени». */
  openText(): string {
    return tr('no set time', 'без времени')
  },

  encode(exit: PlannedExit): JSONObject {
    return compact({
      id: exit.id,
      number: exit.number,
      duration: exit.duration,
      untilStanding: exit.untilStanding,
      note: exit.note,
      breakAfter: exit.breakAfter,
      triggers: exit.triggers,
      earlyEntries: exit.earlyEntries.map(EarlyEntry.encode),
      usesCommonEarlyEntries: exit.usesCommonEarlyEntries,
      isOpen: exit.isOpen,
      // An exit of one time leaves the key out: its plan reads as before in every build.
      marks: exit.marks.length > 0 ? exit.marks : undefined,
      sourceIndex: exit.sourceIndex ?? undefined,
    })
  },

  /** Plans from builds before triggers and conditions decode with none of their own, before ranges with no marks. */
  decode(value: unknown, path = ''): PlannedExit {
    const json = new ObjectReader(value, path)
    const duration = json.number('duration')
    return {
      id: json.uuid('id'),
      number: json.int('number'),
      duration,
      untilStanding: json.bool('untilStanding'),
      note: json.optionalString('note'),
      breakAfter: json.optionalNumber('breakAfter'),
      triggers: json.has('triggers') ? json.array('triggers', expectString) : [],
      earlyEntries: json.has('earlyEntries') ? json.array('earlyEntries', (item, itemPath) => EarlyEntry.decode(item, itemPath)) : [],
      usesCommonEarlyEntries: json.optionalBool('usesCommonEarlyEntries') ?? true,
      isOpen: json.optionalBool('isOpen') ?? false,
      marks: PlannedExit.marksUnder(json.has('marks') ? json.array('marks', expectNumber) : [], duration),
      sourceIndex: json.has('sourceIndex') ? json.optionalNumber('sourceIndex') : null,
    }
  },
}

/** Which exits get the common conditions: all of them or those of at least a minute (`TrainingPlan.CommonEntriesScope`). */
export type CommonEntriesScope = 'all' | 'long'

export const CommonEntriesScope = {
  allCases: ['all', 'long'] as readonly CommonEntriesScope[],

  /** «К длинным»: an exit this long or longer. */
  longExit: 60,

  /** «Ещё выход» has no planned time: its timer counts up, so it is a long one. */
  includes(scope: CommonEntriesScope, exit: PlannedExit): boolean {
    return scope === 'all' || exit.isOpen || exit.duration >= CommonEntriesScope.longExit
  },
}

/** «🚩 Если залаяла, завыла - ни в коем случае не входить, ждём…»: when NOT to come in (`TrainingPlan.Rule`). */
export interface PlanRule {
  /** «Залаяла, завыла». */
  title: string
  /** «ни в коем случае не входить, ждём когда станет чуть спокойнее…». */
  detail: string
  text: string
  /** «…входим когда молчала 30 секунд»: how long the dog must be quiet before coming in, seconds; null if it doesn't say. */
  quietTime: number | null
}

/** «30 секунд», «1 минуту», "30 seconds", "1.5 min". */
const quietTimeRegex = /\d+(?:[.,]\d+)?\s*\p{L}+/gu

function quietTime(source: string): number | null {
  for (const match of source.matchAll(quietTimeRegex)) {
    const seconds = DurationText.sumOfUnits(match[0])
    if (seconds !== null && seconds > 0) return seconds
  }
  return null
}

/** A parsed (and possibly hand-corrected) training schedule. */
export interface TrainingPlan {
  id: string
  title: string
  trainers: string
  /** The schedule's date (epoch ms, noon local time), if the header had one. */
  date: number | null
  notes: string[]
  /** Seconds. */
  defaultBreak: number
  exits: PlannedExit[]
  rawText: string
  /** Conditions for coming back early written once for the whole training (after or before the exits). */
  commonEarlyEntries: EarlyEntry[]
}

export const TrainingPlan = {
  defaultBreakDuration: 120,

  /** Title of a schedule without a header line. */
  defaultTitle(): string {
    return tr('Training', 'Тренировка')
  },

  make(fields: Partial<TrainingPlan> = {}): TrainingPlan {
    return TrainingPlan.foldUntilStanding({
      id: fields.id ?? newUUID(),
      title: fields.title ?? TrainingPlan.defaultTitle(),
      trainers: fields.trainers ?? '',
      date: fields.date ?? null,
      notes: fields.notes ?? [],
      defaultBreak: fields.defaultBreak ?? TrainingPlan.defaultBreakDuration,
      exits: fields.exits ?? [],
      rawText: fields.rawText ?? '',
      commonEarlyEntries: fields.commonEarlyEntries ?? [],
    })
  },

  /** Break that follows the exit at `index` (falls back to the default break). */
  breakAfter(plan: TrainingPlan, index: number): number {
    if (index < 0 || index >= plan.exits.length) return plan.defaultBreak
    return plan.exits[index].breakAfter ?? plan.defaultBreak
  },

  /** Sum of planned exits and the breaks between them (the last break is excluded). */
  estimatedDuration(plan: TrainingPlan): number {
    let total = 0
    plan.exits.forEach((exit, index) => {
      total += exit.duration
      if (index < plan.exits.length - 1) total += TrainingPlan.breakAfter(plan, index)
    })
    return total
  },

  /** `estimatedDuration` with every range at its first time: the shortest the training may be. The same without ranges. */
  estimatedShortestDuration(plan: TrainingPlan): number {
    return plan.exits.reduce((total, exit) => total - (exit.duration - PlannedExit.shortest(exit)), TrainingPlan.estimatedDuration(plan))
  },

  /** Some exit has several times: its line shows them (and the room for them is kept under the others' lines). */
  hasExitMarks(plan: TrainingPlan): boolean {
    return plan.exits.some(PlannedExit.hasMarks)
  },

  isValid(plan: TrainingPlan): boolean {
    return plan.exits.length > 0
  },

  // MARK: - Conditions for coming back early

  /** Conditions that apply to `exit`: its own, or the plan's common ones when it has none and they apply to it. */
  earlyEntries(plan: TrainingPlan, exit: PlannedExit): EarlyEntry[] {
    return exit.earlyEntries.length === 0 && exit.usesCommonEarlyEntries ? plan.commonEarlyEntries : exit.earlyEntries
  },

  /**
   * «ИЛИ до вставания» of the schedule or of an older build becomes the exit's own «Встала → сразу»:
   * - The lines under the exit keep the word when one of them is about standing up («встала и пошла → 1:00» says
   *   what standing up means for this exit); otherwise «Встала → сразу» goes in front of them.
   * - Over the training's common conditions the exit's word wins: it gets «Встала → сразу» and a copy of the common
   *   ones without those about standing up («встала и пошла → 4:00» never comes after «встала → сразу»; the two
   *   together were a contradiction on the screen). Common ones that already say «встала → сразу» stay common.
   */
  foldUntilStanding(plan: TrainingPlan): TrainingPlan {
    // Taking «ИЛИ до вставания» out of a trigger sets `untilStanding`, so without it nothing changed.
    const untangled = plan.exits.map(PlannedExit.takeUntilStandingOutOfTriggers)
    if (!untangled.some((exit) => exit.untilStanding)) return plan
    const exits = untangled.map((exit): PlannedExit => {
      if (!exit.untilStanding) return exit
      const cleared = { ...exit, untilStanding: false }
      if (exit.earlyEntries.length > 0) {
        if (exit.earlyEntries.some(EarlyEntry.isStandingUp)) return cleared
        return { ...cleared, earlyEntries: [EarlyEntry.untilStanding(), ...exit.earlyEntries] }
      }
      const common = exit.usesCommonEarlyEntries ? plan.commonEarlyEntries : []
      if (common.some(EarlyEntry.isUntilStanding)) return cleared
      const rest = common.filter((entry) => !EarlyEntry.isStandingUp(entry)).map(EarlyEntry.copy)
      return { ...cleared, earlyEntries: [EarlyEntry.untilStanding(), ...rest], usesCommonEarlyEntries: false }
    })
    return { ...plan, exits }
  },

  /**
   * The exit may end before its planned time — the 🏃 on its chip in the exit strip: a condition that comes sooner
   * than the plan does («встала → сразу»; «встала → 4:00» on an 8-minute exit, while on a 15-second one it never
   * comes). A time the parser couldn't read counts; an extra exit without a plan takes any condition.
   */
  canEndEarly(plan: TrainingPlan, exit: PlannedExit): boolean {
    return TrainingPlan.earlyEntries(plan, exit).some((entry) => entry.delay === null || exit.isOpen || entry.delay < exit.duration)
  },

  /** `exit` shows the plan's common conditions (none of its own). */
  usesCommonEarlyEntries(plan: TrainingPlan, exit: PlannedExit): boolean {
    return exit.earlyEntries.length === 0 && exit.usesCommonEarlyEntries && plan.commonEarlyEntries.length > 0
  },

  /** The scope the exits now follow; `null` when they were picked one by one. */
  commonEntriesScope(plan: TrainingPlan): CommonEntriesScope | null {
    const candidates = plan.exits.filter((exit) => exit.earlyEntries.length === 0)
    // When both fit (no exit under a minute follows the common conditions or not), «к длинным»: the parser's default,
    // and an exit added later keeps it.
    const order: CommonEntriesScope[] = ['long', 'all']
    return (
      order.find((scope) =>
        candidates.every((exit) => exit.usesCommonEarlyEntries === CommonEntriesScope.includes(scope, exit)),
      ) ?? null
    )
  },

  /**
   * `plan`, an edit of `old`, with the exits still following `old`'s scope: a new exit or one with a new time gets
   * the common conditions as «ко всем» / «к длинным» says (a 45-second exit stretched to 2 minutes gets them under
   * «к длинным»). The switches flipped one by one stay, and under «Выбрать» nothing changes.
   */
  keepingCommonEntriesScope(plan: TrainingPlan, old: TrainingPlan): TrainingPlan {
    const scope = TrainingPlan.commonEntriesScope(old)
    if (scope === null) return plan
    const durations = new Map<string, number>()
    for (const exit of old.exits) if (!durations.has(exit.id)) durations.set(exit.id, exit.duration)
    let changed = false
    const exits = plan.exits.map((exit) => {
      if (exit.earlyEntries.length > 0 || durations.get(exit.id) === exit.duration) return exit
      const uses = CommonEntriesScope.includes(scope, exit)
      if (uses === exit.usesCommonEarlyEntries) return exit
      changed = true
      return { ...exit, usesCommonEarlyEntries: uses }
    })
    return changed ? { ...plan, exits } : plan
  },

  /** Exits with their own conditions keep them. */
  applyCommonEarlyEntries(plan: TrainingPlan, scope: CommonEntriesScope): TrainingPlan {
    return {
      ...plan,
      exits: plan.exits.map((exit) =>
        exit.earlyEntries.length === 0 ? { ...exit, usesCommonEarlyEntries: CommonEntriesScope.includes(scope, exit) } : exit,
      ),
    }
  },

  /** Turns the common conditions the exit at `index` shows into its own, so they can be changed for this exit alone. */
  detachEarlyEntries(plan: TrainingPlan, index: number): TrainingPlan {
    if (index < 0 || index >= plan.exits.length || !TrainingPlan.usesCommonEarlyEntries(plan, plan.exits[index])) return plan
    const exits = [...plan.exits]
    exits[index] = { ...exits[index], earlyEntries: plan.commonEarlyEntries.map(EarlyEntry.copy), usesCommonEarlyEntries: false }
    return { ...plan, exits }
  },

  // MARK: - Rules for the whole training

  /**
   * «🔖 Фальстарт: если пошла к двери в первые 20 секунд длинного выхода…»: how long into an exit a return still
   * counts as a false start, in seconds. `null` when the schedule doesn't say (`falseStartButtonWindow` then).
   */
  falseStartWindow(plan: TrainingPlan): number | null {
    for (const note of plan.notes) {
      if (!PlanParser.isFalseStartRule(PlanParser.stripDecorations(note).toLowerCase())) continue
      const match = firstSecondsRegex.exec(note)
      if (!match) continue
      const window = DurationText.sumOfUnits(match[1])
      if (window === null || !(window > 0)) continue
      return window
    }
    return null
  },

  /** How long into an exit «Фальстарт» stays on screen, seconds: the trainer's window, else `defaultFalseStartWindow`. */
  falseStartButtonWindow(plan: TrainingPlan): number {
    return TrainingPlan.falseStartWindow(plan) ?? TrainingPlan.defaultFalseStartWindow
  },

  /**
   * Without the trainer's rule: 20 seconds, the trainer's own number where the rule is written. A button that stood
   * the whole exit in the schedules without it looked broken beside the one that folded away in those with it
   * (2026-11-20).
   */
  defaultFalseStartWindow: 20,

  /**
   * The note that says when not to come in: the trainer's 🚩 rule (the parser keeps the flag on the note), else the
   * first note whose words say so. Her other 🚩 notes («🚩 Если всё супер спокойно… - продлеваем до 40 минут») are not
   * it: plans saved with them read right too, as this looks at the words.
   */
  doNotEnterRule(plan: TrainingPlan): PlanRule | null {
    const note =
      plan.notes.find((text) => PlanParser.hasMark(text, '🚩') && PlanParser.isDoNotEnterRule(text)) ??
      plan.notes.find((text) => PlanParser.isDoNotEnterRule(text))
    if (note === undefined) return null
    const { title, detail } = PlanParser.splitCondition(note)
    return { title: title ?? tr('Do not come in', 'Не входить'), detail, text: note, quietTime: quietTime(detail || note) }
  },

  /**
   * What an edit changed, for the session log: "перерывы 2 мин → 3 мин", "выход 4: 45 с → 1 мин",
   * "перерыв после выхода 5: 2 мин → 5 мин", "добавлен выход 6 — 30 с", "убран выход 7". Exits are matched by id.
   */
  changes(plan: TrainingPlan, old: TrainingPlan): string[] {
    const changes: string[] = []
    const short = DurationText.short
    if (plan.defaultBreak !== old.defaultBreak) {
      changes.push(
        tr(`breaks ${short(old.defaultBreak)} → ${short(plan.defaultBreak)}`, `перерывы ${short(old.defaultBreak)} → ${short(plan.defaultBreak)}`),
      )
    }
    plan.exits.forEach((exit, index) => {
      const oldIndex = old.exits.findIndex((other) => sameUUID(other.id, exit.id))
      const description = PlannedExit.durationDescription(exit)
      if (oldIndex < 0) {
        changes.push(tr(`exit ${exit.number} added — ${description}`, `добавлен выход ${exit.number} — ${description}`))
        return
      }
      const was = old.exits[oldIndex]
      // «или до вставания» is a condition now: «ранний вход» below says it changed.
      if (was.duration !== exit.duration || !deepEqual(was.marks ?? [], exit.marks ?? [])) {
        const before = PlannedExit.durationDescription(was)
        changes.push(tr(`exit ${exit.number}: ${before} → ${description}`, `выход ${exit.number}: ${before} → ${description}`))
      }
      if (!deepEqual(was.triggers, exit.triggers)) {
        changes.push(tr(`exit ${exit.number}: triggers`, `выход ${exit.number}: триггеры`))
      }
      if (!deepEqual(TrainingPlan.earlyEntries(old, was), TrainingPlan.earlyEntries(plan, exit))) {
        changes.push(tr(`exit ${exit.number}: coming back early`, `выход ${exit.number}: ранний вход`))
      }
      if (PlannedExit.noteText(was) !== PlannedExit.noteText(exit)) {
        changes.push(tr(`exit ${exit.number}: note`, `выход ${exit.number}: заметка`))
      }
      // Own breaks only: a new common break is already said above.
      const before = TrainingPlan.breakAfter(old, oldIndex)
      const after = TrainingPlan.breakAfter(plan, index)
      if ((was.breakAfter !== null || exit.breakAfter !== null) && before !== after && index < plan.exits.length - 1) {
        changes.push(
          tr(
            `break after exit ${exit.number}: ${short(before)} → ${short(after)}`,
            `перерыв после выхода ${exit.number}: ${short(before)} → ${short(after)}`,
          ),
        )
      }
    })
    for (const exit of old.exits) {
      if (!plan.exits.some((other) => sameUUID(other.id, exit.id))) {
        changes.push(tr(`exit ${exit.number} removed`, `убран выход ${exit.number}`))
      }
    }
    return changes
  },

  /** A copy with exit numbers rewritten to 1…n in order (`renumber()`). */
  renumbered(plan: TrainingPlan): TrainingPlan {
    return { ...plan, exits: plan.exits.map((exit, index) => ({ ...exit, number: index + 1 })) }
  },

  /** Short label used in lists, e.g. "05.10.2026 · Тренировка на понедельник". */
  displayTitle(plan: TrainingPlan): string {
    const trimmed = trimWhitespaces(plan.title)
    return plan.date !== null ? `${TrainingPlan.formatDate(plan.date)} · ${trimmed}` : trimmed
  },

  /** The schedule's date: "05.10.2026" / "10/05/2026" (`TrainingPlan.dateFormatter`). */
  formatDate(ms: number): string {
    return formatDate(ms, 'ddMMyyyy')
  },

  encode(plan: TrainingPlan, dates: DateEncoding): JSONObject {
    return compact({
      id: plan.id,
      title: plan.title,
      trainers: plan.trainers,
      date: plan.date === null ? null : encodeDate(plan.date, dates),
      notes: plan.notes,
      defaultBreak: plan.defaultBreak,
      exits: plan.exits.map(PlannedExit.encode),
      rawText: plan.rawText,
      commonEarlyEntries: plan.commonEarlyEntries.map(EarlyEntry.encode),
    })
  },

  /**
   * A plan from a build before conditions keeps «🟡 Если встала - входим через 15 секунд» among its notes: such
   * notes become its common conditions.
   */
  decode(value: unknown, dates: DateEncoding, path = ''): TrainingPlan {
    const json = new ObjectReader(value, path)
    let notes = json.array('notes', expectString)
    let commonEarlyEntries: EarlyEntry[]
    if (json.has('commonEarlyEntries')) {
      commonEarlyEntries = json.array('commonEarlyEntries', (item, itemPath) => EarlyEntry.decode(item, itemPath))
    } else {
      commonEarlyEntries = notes.flatMap((note) => PlanParser.parseEarlyEntry(note) ?? [])
      notes = notes.filter((note) => PlanParser.parseEarlyEntry(note) === null)
    }
    return TrainingPlan.foldUntilStanding({
      id: json.uuid('id'),
      title: json.string('title'),
      trainers: json.string('trainers'),
      date: json.optionalDate('date', dates),
      notes,
      defaultBreak: json.number('defaultBreak'),
      exits: json.array('exits', (item, itemPath) => PlannedExit.decode(item, itemPath)),
      rawText: json.string('rawText'),
      commonEarlyEntries,
    })
  },
}
