// The trainer's text, line by line, and what the plan made of each line (port of `MacSourceLine`, `MacPlanLineMap` and
// `MacPlanTextLink`, App/Sources/Mac/Plan/MacPlanSupport.swift): which exit a line went to, which words the plan read
// and which of them the owner has changed since.
import { DurationText } from '@core/durationText'
import { EarlyEntry, PlannedExit, TrainingPlan } from '@core/models'
import { PlanParser, type SourceLineKind } from '@core/planParser'

/// What a line of the trainer's text set in the plan.
export type SourceTarget =
  /// An exit's own line; `ordinal` — its place among the exit lines, the index of the exit `PlanParser` made of it.
  | { kind: 'exit'; ordinal: number }
  /// A line under an exit: its condition, its own break, its note.
  | { kind: 'underExit'; ordinal: number }
  /// The first line: the training's name, the trainers, the date.
  | { kind: 'header' }
  /// «Все перерывы 2 минуты».
  | { kind: 'commonBreak' }
  /// A condition for coming back early for the whole training.
  | { kind: 'commonCondition' }
  /// The trainer's 🚩: wait for quiet before coming in.
  | { kind: 'quietRule' }
  /// «🔖 Фальстарт: …».
  | { kind: 'falseStartRule' }
  /// Words the plan keeps as they are (a note), or a blank line.
  | { kind: 'none' }

/// What the pointer is over on the plan's side of the link with the trainer's text (the review's table and chips, the
/// timeline before the start): its lines light in the text, and a line under the pointer lights it back.
export type PlanPointer =
  /// The exit's line and its conditions.
  | { kind: 'exit'; id: string }
  /// The break after the exit: its own line, or «Все перерывы…» when it is the common one.
  | { kind: 'breakAfter'; id: string }
  | { kind: 'commonBreak' }
  | { kind: 'commonConditions' }
  | { kind: 'quietRule' }

export function samePointer(a: PlanPointer | null, b: PlanPointer | null): boolean {
  if (a === null || b === null) return a === b
  return a.kind === b.kind && ('id' in a ? a.id : null) === ('id' in b ? b.id : null)
}

/// One line of the trainer's text as the parser reads it (`PlanParser.sourceLines`) and what it set in the plan.
export interface TrainerLine {
  id: number
  text: string
  kind: SourceLineKind
  target: SourceTarget
  /// The exit's number as the trainer wrote it (an exit line).
  writtenNumber: number | null
}

export function lineOrdinal(line: TrainerLine): number | null {
  return line.target.kind === 'exit' || line.target.kind === 'underExit' ? line.target.ordinal : null
}

let linesCache: { text: string; lines: TrainerLine[] } | null = null

export function trainerLines(text: string): TrainerLine[] {
  if (linesCache?.text === text) return linesCache.lines
  let ordinal = -1
  const lines = PlanParser.sourceLines(text).map((line): TrainerLine => {
    if (line.kind === 'exit') ordinal += 1
    // A line that carries an exit's number is under the last exit line.
    const under: SourceTarget = line.exitNumber === null || ordinal < 0 ? { kind: 'none' } : { kind: 'underExit', ordinal }
    let target: SourceTarget
    switch (line.kind) {
      case 'exit':
        target = { kind: 'exit', ordinal }
        break
      case 'blank':
        target = { kind: 'none' }
        break
      case 'header':
        target = { kind: 'header' }
        break
      case 'doNotEnter':
        target = { kind: 'quietRule' }
        break
      case 'falseStart':
        target = { kind: 'falseStartRule' }
        break
      case 'earlyEntry':
        target = line.exitNumber === null ? { kind: 'commonCondition' } : under
        break
      case 'note':
        target =
          line.exitNumber !== null
            ? under
            : PlanParser.commonBreak(PlanParser.stripDecorations(line.text)) !== null
              ? { kind: 'commonBreak' }
              : { kind: 'none' }
        break
      case 'breakTime':
        target = under
        break
    }
    return { id: line.id, text: line.text, kind: line.kind, target, writtenNumber: line.kind === 'exit' ? line.exitNumber : null }
  })
  linesCache = { text, lines }
  return lines
}

// MARK: - Which exit each line became

const ordinalsCache = new Map<string, Map<string, number>>()

/// Exit id → the ordinal of its line among the exit lines: the exit's `sourceIndex` (its place among the text's exits,
/// kept through a reorder, none for an exit added by hand). A plan from a build before it is matched once, at its first
/// look, by order or by the number written in the text.
function exitOrdinals(plan: TrainingPlan, lines: TrainerLine[]): Map<string, number> {
  // `?? null`: a plan object from before the key (never through the codecs) has none.
  const sourced = plan.exits.flatMap((exit) => ((exit.sourceIndex ?? null) === null ? [] : [[exit.id, exit.sourceIndex!] as const]))
  if (sourced.length) return new Map(sourced)
  const known = ordinalsCache.get(plan.id)
  if (known) return known
  const exitLines = lines.filter((line) => line.kind === 'exit')
  if (!exitLines.length) return new Map()
  if (exitLines.length === plan.exits.length) {
    const map = new Map(plan.exits.map((exit, index) => [exit.id, index]))
    ordinalsCache.set(plan.id, map)
    return map
  }
  // Edited before the first look: by the number written in the text.
  const map = new Map<string, number>()
  for (const exit of plan.exits) {
    const line = exitLines.find((item) => item.writtenNumber === exit.number)
    const ordinal = line ? lineOrdinal(line) : null
    if (ordinal !== null) map.set(exit.id, ordinal)
  }
  return map
}

let trainerCache: { text: string; plan: TrainingPlan } | null = null

/// The plan as the trainer's text says it: what the owner changed since shows against it.
export function trainerPlan(text: string): TrainingPlan {
  if (trainerCache?.text !== text) trainerCache = { text, plan: PlanParser.parse(text) }
  return trainerCache.plan
}

/// The link between the trainer's text and the plan: which exit each exit line became, and what the text says of each.
export interface PlanTextLink {
  lines: TrainerLine[]
  /// Exit id → the ordinal of its exit line.
  ordinals: Map<string, number>
  /// The plan's exit of each exit line, by the line's ordinal.
  exits: Map<number, PlannedExit>
  /// The plan now, and as the text says it.
  plan: TrainingPlan
  trainer: TrainingPlan
  hasText: boolean
}

export function planTextLink(plan: TrainingPlan): PlanTextLink {
  const lines = trainerLines(plan.rawText)
  const ordinals = exitOrdinals(plan, lines)
  const exits = new Map<number, PlannedExit>()
  for (const exit of plan.exits) {
    const ordinal = ordinals.get(exit.id)
    if (ordinal !== undefined && !exits.has(ordinal)) exits.set(ordinal, exit)
  }
  return { lines, ordinals, exits, plan, trainer: trainerPlan(plan.rawText), hasText: lines.some((line) => line.kind !== 'blank') }
}

/// The plan's exit a line belongs to (its own line or one under it).
export function exitOfLine(link: PlanTextLink, line: TrainerLine): PlannedExit | null {
  const ordinal = lineOrdinal(line)
  return ordinal === null ? null : link.exits.get(ordinal) ?? null
}

/// The trainer's time behind the door for the exit, when it came from the text.
export function trainerExit(link: PlanTextLink, exit: PlannedExit): PlannedExit | null {
  const ordinal = link.ordinals.get(exit.id)
  return ordinal === undefined ? null : link.trainer.exits[ordinal] ?? null
}

/// The trainer's break after the exit (the common one when she gave it none of its own); `null` for the last.
export function trainerBreak(link: PlanTextLink, exit: PlannedExit): number | null {
  const ordinal = link.ordinals.get(exit.id)
  if (ordinal === undefined || ordinal >= link.trainer.exits.length - 1) return null
  return TrainingPlan.breakAfter(link.trainer, ordinal)
}

/// What the line stands for on the plan's side; `null` for the header, a note and the false-start rule.
export function linePointer(link: PlanTextLink, line: TrainerLine): PlanPointer | null {
  switch (line.target.kind) {
    case 'exit':
    case 'underExit': {
      const exit = exitOfLine(link, line)
      if (!exit) return null
      return line.kind === 'breakTime' ? { kind: 'breakAfter', id: exit.id } : { kind: 'exit', id: exit.id }
    }
    case 'commonBreak':
      return { kind: 'commonBreak' }
    case 'commonCondition':
      return { kind: 'commonConditions' }
    case 'quietRule':
      return { kind: 'quietRule' }
    default:
      return null
  }
}

/// The lines of `exits` (ids): each exit's line with everything under it.
export function linesOfExits(link: PlanTextLink, exits: Iterable<string>): Set<number> {
  const ordinals = new Set<number>()
  for (const id of exits) {
    const ordinal = link.ordinals.get(id)
    if (ordinal !== undefined) ordinals.add(ordinal)
  }
  return new Set(link.lines.filter((line) => ordinals.has(lineOrdinal(line) ?? -1)).map((line) => line.id))
}

/// The lines `pointer` stands for.
export function linesOfPointer(link: PlanTextLink, pointer: PlanPointer | null): Set<number> {
  const all = (kind: SourceTarget['kind']) => new Set(link.lines.filter((line) => line.target.kind === kind).map((line) => line.id))
  switch (pointer?.kind) {
    case undefined:
      return new Set()
    case 'exit':
    case 'breakAfter': {
      const ordinal = link.ordinals.get(pointer.id)
      const own = ordinal === undefined ? [] : link.lines.filter((line) => lineOrdinal(line) === ordinal)
      const wanted = own.filter((line) => (line.kind === 'breakTime') === (pointer.kind === 'breakAfter')).map((line) => line.id)
      return pointer.kind === 'breakAfter' && !wanted.length ? all('commonBreak') : new Set(wanted)
    }
    case 'commonBreak':
      return all('commonBreak')
    case 'commonConditions':
      return all('commonCondition')
    case 'quietRule':
      return all('quietRule')
  }
}

// MARK: - Words

export type WordRole = 'quiet' | 'faint' | 'plain' | 'strong' | 'title' | 'exitTime' | 'trigger' | 'info' | 'infoTime' | 'danger' | 'rule'

export interface WordRun {
  text: string
  role: WordRole
  /// The owner has changed it since: struck through and faded.
  stale: boolean
}

/// «1 минута», «1ч 10мин» (one-letter units too), and the bare numbers of a range, «45-60 секунд», «25-30-45-60 минут».
const durationRegex =
  /\d+(?:[.,]\d+)?\s*(?:час\p{L}*|мин\p{L}*|сек\p{L}*|hour\p{L}*|hr\p{L}*|min\p{L}*|sec\p{L}*|[чhмmсs](?!\p{L}))|\d+(?:[.,]\d+)?(?=(?:\s*[-–—−]\s*\d+(?:[.,]\d+)?)+\s*(?:час|мин|сек|hour|hr|min|sec|[чhмmсs](?!\p{L})))/giu
const exitLabelRegex =
  /\d+(?:st|nd|rd|th)?\s*[-–—.)]?\s*(?:выход|exit|departure)\p{L}*|(?:выход|exit|departure)\p{L}*\s*(?:№|#|no\.?)?\s*\d+/iu
const standingRegex = /(?:или\s+)?(?:до\s+вставания|пока\s+не\s+встанет)|(?:or\s+)?until[^+()]*stand\p{L}*(?:\s+up(?!\p{L}))?/iu
const triggerRegex = /\+\s*([^+(]+)/gu
/// « - » between the header's parts.
const dashRegex = /\s[-–—]\s/gu
const dateRegex = /\d{1,2}[./]\d{1,2}[./]\d{2,4}/u

function sameDay(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b
  return new Date(a).toDateString() === new Date(b).toDateString()
}

/// The words with what the plan read from them marked: an exit's time in the exits' pink, its triggers in the ⚡'s amber,
/// the times of breaks and conditions blue, «ИЛИ до вставания» blue like 🏃 where it became the exit's condition, what
/// the dog does in full white, the wait for quiet red, the training's name bold and its trainers and date brighter; the
/// rest quieter, a note quieter still. A word the owner has changed since is `stale`; an exit taken out of the plan, its
/// whole lines. `muted` (during a training, away from the exit under way): the wait for quiet in plain quiet words, its
/// red left to the ⛔ at its side; the other colours go in CSS.
export function lineWords(link: PlanTextLink, line: TrainerLine, muted = false): WordRun[] {
  const { text, kind, target } = line
  const { plan, trainer } = link
  if (kind === 'blank') return []
  const exit = exitOfLine(link, line)
  const removed = lineOrdinal(line) !== null && exit === null
  const words = PlanParser.stripDecorations(text)
  const marks: { start: number; end: number; role: WordRole; stale: boolean }[] = []
  const add = (start: number, end: number, role: WordRole, stale = false) => {
    if (end > start) marks.push({ start, end, role, stale })
  }
  const times = (role: WordRole, stale = false, before = Infinity) => {
    for (const match of text.matchAll(durationRegex)) {
      if (match.index < before) add(match.index, match.index + match[0].length, role, stale)
    }
  }
  const mark = (part: string | null | undefined, role: WordRole, stale = false) => {
    if (!part) return
    const start = text.toLowerCase().indexOf(part.toLowerCase())
    if (start >= 0) add(start, start + part.length, role, stale)
  }

  let base: WordRole = 'quiet'
  switch (kind) {
    case 'header': {
      // «Тренировка на воскресенье - Аня/Марк - 04.10.2026»: the parts between the dashes, as the parser reads them.
      const parts: { start: number; end: number }[] = []
      let cursor = 0
      for (const dash of text.matchAll(dashRegex)) {
        parts.push({ start: cursor, end: dash.index })
        cursor = dash.index + dash[0].length
      }
      parts.push({ start: cursor, end: text.length })
      parts.forEach((part, index) => {
        if (dateRegex.test(text.slice(part.start, part.end))) add(part.start, part.end, 'strong', !sameDay(plan.date, trainer.date))
        else if (index === 0) add(part.start, part.end, 'title', plan.title !== trainer.title)
        else add(part.start, part.end, 'strong', plan.trainers !== trainer.trainers)
      })
      break
    }
    case 'exit': {
      const label = exitLabelRegex.exec(text)
      if (label) add(label.index, label.index + label[0].length, 'strong')
      const standing = standingRegex.exec(text)
      const written = PlanParser.parseExit(words)
      // The exit's time: before «ИЛИ» and the triggers.
      const timeStale =
        exit !== null &&
        !exit.isOpen &&
        written !== null &&
        (written.duration !== exit.duration || written.marks.join() !== (exit.marks ?? []).join())
      const plus = text.indexOf('+')
      times('exitTime', timeStale, Math.min(plus < 0 ? Infinity : plus, standing?.index ?? Infinity))
      for (const match of text.matchAll(triggerRegex)) {
        const start = match.index + match[0].length - match[1].length
        let end = start + match[1].length
        if (standing && standing.index >= start && standing.index < end) end = standing.index
        while (end > start && /\s/u.test(text[end - 1])) end -= 1
        const trigger = text.slice(start, end).toLowerCase()
        add(start, end, 'trigger', exit !== null && !exit.triggers.some((item) => item.toLowerCase() === trigger))
      }
      // «ИЛИ до вставания» marked only where it became the exit's own condition «встала → сразу» (its own lines about
      // standing up say it otherwise); struck through once the owner took that condition away.
      const source = trainer.exits[lineOrdinal(line) ?? -1]
      if (standing && source && TrainingPlan.earlyEntries(trainer, source).some(EarlyEntry.isUntilStanding)) {
        const stale = exit !== null && !TrainingPlan.earlyEntries(plan, exit).some(EarlyEntry.isUntilStanding)
        add(standing.index, standing.index + standing[0].length, 'info', stale)
      }
      break
    }
    case 'earlyEntry': {
      const entries = target.kind === 'commonCondition' ? plan.commonEarlyEntries : exit ? TrainingPlan.earlyEntries(plan, exit) : null
      const written = PlanParser.parseEarlyEntry(text)
      const match = entries?.find((entry) => entry.event.toLowerCase() === written?.event.toLowerCase()) ?? null
      const gone = entries !== null && match === null
      mark(written?.event, 'plain', gone)
      times('infoTime', gone || (match !== null && (match.delay ?? 0) !== (written?.delay ?? 0)))
      break
    }
    case 'breakTime': {
      const index = exit ? plan.exits.findIndex((item) => item.id === exit.id) : -1
      const written = DurationText.sumOfUnits(words)
      const stale = index >= 0 && index < plan.exits.length - 1 && written !== null && TrainingPlan.breakAfter(plan, index) !== written
      times('infoTime', stale)
      break
    }
    case 'doNotEnter':
      if (!muted) {
        mark(PlanParser.splitCondition(text).title, 'plain')
        times('danger')
      }
      break
    case 'falseStart': {
      const colon = text.indexOf(':')
      add(0, colon < 0 ? text.length : colon + 1, 'rule')
      break
    }
    case 'note':
      if (target.kind === 'commonBreak') {
        const written = PlanParser.commonBreak(words)
        times('infoTime', written !== null && written !== plan.defaultBreak)
      } else {
        base = target.kind === 'none' ? 'faint' : 'quiet'
      }
      break
  }

  marks.sort((a, b) => a.start - b.start)
  const runs: WordRun[] = []
  const push = (start: number, end: number, role: WordRole, stale = false) => {
    if (end > start) runs.push({ text: text.slice(start, end), role: removed ? 'quiet' : role, stale: stale || removed })
  }
  let cursor = 0
  for (const item of marks) {
    if (item.start < cursor) continue
    push(cursor, item.start, base)
    push(item.start, item.end, item.role, item.stale)
    cursor = item.end
  }
  push(cursor, text.length, base)
  return runs
}
