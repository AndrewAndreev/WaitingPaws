// Plan wording and editing shared by the schedule review dialog and the plan timeline (port of `MacPlanFormat`
// and the editing helpers of `MacPlanReviewSheet`). Pure functions over plain `TrainingPlan` objects: every
// edit returns a new plan, numbers are rewritten 1…n after anything that changes the order.
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { coreLocale } from '@core/localization'
import { EarlyEntry, PlannedExit, TrainingPlan } from '@core/models'
import { PlanParser } from '@core/planParser'
import { roundHalfAwayFromZero } from '@core/text'

export const PlanFormat = {
  /// A length in the plan, one form everywhere and as on the Mac and iPhone: "45 с", "2 мин", "2 мин 30 с" (never
  /// "2:30", which reads as a moment).
  cell(seconds: number): string {
    return DurationText.short(seconds)
  },

  /// "≈ 28 мин" for one length (seconds dropped from ten minutes up).
  approx(seconds: number): string {
    const total = DurationText.wholeSeconds(seconds)
    return total >= 600 ? t('≈ %lld min', roundHalfAwayFromZero(total / 60)) : '≈ ' + DurationText.short(seconds)
  },

  /// "+30 с", "−1 мин".
  signed(delta: number): string {
    return (delta < 0 ? '−' : '+') + DurationText.short(Math.abs(delta))
  },

  /// «встала и пошла 1:00», «легла сразу»: the trainer's words and the time, a condition's one form in a line.
  entryWords(entry: EarlyEntry): string {
    const [first = '', ...rest] = Array.from(entry.event)
    const time = entry.delay !== null && entry.delay > 0 ? DurationText.clock(entry.delay) : EarlyEntry.unreadDelay(entry) ?? t('right away')
    return `${first.toLowerCase()}${rest.join('')} ${time}`
  },

  /// Delays offered for a condition: right away to ten minutes.
  entryPresets: [0, 10, 15, 20, 30, 40, 60, 90, 120, 180, 300, 600] as readonly number[],

  /// «Ждать тишины 30 с»: the trainer's rule against coming in (`note`), what it asks (it holds on every exit).
  quietRuleTitle(note: string): string {
    const time = quietTime(note)
    return time === null ? t('Wait for quiet') : t('Wait for quiet %@', DurationText.short(time))
  },

  /// The schedule's date as the history writes it: «Вс, 4 окт.», with the year when it is not this one.
  day(ms: number, now = Date.now()): string {
    const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear()
    const text = new Intl.DateTimeFormat(coreLocale(), { weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(ms)
    return text.slice(0, 1).toUpperCase() + text.slice(1)
  },

  /// «после 3-го — 5 мин, после 5-го — 1 мин».
  breaksList(breaks: readonly { number: number; value: number }[]): string {
    return breaks.map((item) => t('after #%lld — %@', item.number, DurationText.short(item.value))).join(', ')
  },

  /// Exit durations offered in the editor (from «выйти и вернуться» to ten minutes).
  exitPresets: [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600] as readonly number[],
  /// Breaks between exits.
  breakPresets: [60, 90, 120, 180, 240, 300, 420, 600, 900] as readonly number[],
}

/// «…входим когда молчала 30 секунд»: how long the dog must be quiet before coming in, if the rule says (Swift's
/// `TrainingPlan.Rule.quietTime`).
export function quietTime(note: string): number | null {
  const { detail } = PlanParser.splitCondition(note)
  for (const match of (detail === '' ? note : detail).matchAll(/\d+(?:[.,]\d+)?\s*\p{L}+/gu)) {
    const seconds = DurationText.sumOfUnits(match[0])
    if (seconds !== null && seconds > 0) return seconds
  }
  return null
}

/// The result of an edit that also moves the table selection.
export interface PlanEdit {
  plan: TrainingPlan
  selection: string[]
}

function renumbered(plan: TrainingPlan, exits: PlannedExit[]): TrainingPlan {
  return TrainingPlan.renumbered({ ...plan, exits })
}

/// Exits that set their own break (the last exit's break never plays).
export function ownBreaks(plan: TrainingPlan): PlannedExit[] {
  return plan.exits.slice(0, -1).filter((exit) => exit.breakAfter !== null)
}

/// Indices of the selected exits, in plan order.
export function selectedIndices(plan: TrainingPlan, selection: Iterable<string>): number[] {
  const ids = new Set(selection)
  return plan.exits.flatMap((exit, index) => (ids.has(exit.id) ? [index] : []))
}

/// A new time keeps the exit's marks under it (`PlannedExit.updated`).
export function updateExit(plan: TrainingPlan, id: string, patch: Partial<Omit<PlannedExit, 'id'>>): TrainingPlan {
  return { ...plan, exits: plan.exits.map((exit) => (exit.id === id ? PlannedExit.updated(exit, patch) : exit)) }
}

// `fixed` below: during a training, how many exits from the start are done or running. They are changed in place, but
// never removed or moved, and nothing is put in between them.

/// A new exit after the last selected one (or at the end) with the duration of the exit above it.
export function addExit(plan: TrainingPlan, selection: Iterable<string>, fixed = 0): PlanEdit {
  const indices = selectedIndices(plan, selection)
  const index = Math.max(fixed - 1, indices.length ? indices[indices.length - 1] : plan.exits.length - 1)
  const template = index >= 0 ? plan.exits[index] : undefined
  const exit = PlannedExit.make({ number: 0, duration: template?.duration ?? 30 })
  const exits = [...plan.exits]
  exits.splice(index + 1, 0, exit)
  return { plan: renumbered(plan, exits), selection: [exit.id] }
}

/// Copies of the selected exits right after the last selected one: the owner's, with new ids and no line of the
/// trainer's text.
export function duplicateExits(plan: TrainingPlan, selection: Iterable<string>, fixed = 0): PlanEdit | null {
  const indices = selectedIndices(plan, selection)
  if (!indices.length) return null
  const copies = indices.map((index) => ({ ...plan.exits[index], id: PlannedExit.make({ number: 0, duration: 0 }).id, sourceIndex: null }))
  const exits = [...plan.exits]
  exits.splice(Math.max(fixed - 1, indices[indices.length - 1]) + 1, 0, ...copies)
  return { plan: renumbered(plan, exits), selection: copies.map((exit) => exit.id) }
}

/// Removes the selected exits; at least one exit stays (a plan without exits cannot start). The row that takes the
/// place of the first removed one becomes selected.
export function deleteExits(plan: TrainingPlan, selection: Iterable<string>, fixed = 0): PlanEdit | null {
  const indices = selectedIndices(plan, selection).filter((index) => index >= fixed)
  if (!indices.length || plan.exits.length <= indices.length) return null
  const removed = new Set(indices)
  const exits = plan.exits.filter((_, index) => !removed.has(index))
  const next = exits[Math.min(indices[0], exits.length - 1)]
  return { plan: renumbered(plan, exits), selection: next ? [next.id] : [] }
}

export function canDelete(plan: TrainingPlan, selection: Iterable<string>, fixed = 0): boolean {
  const count = selectedIndices(plan, selection).filter((index) => index >= fixed).length
  return count > 0 && plan.exits.length > count
}

/// Swift's `Array.move(fromOffsets:toOffset:)`: the elements at `offsets` (kept in order) land before the element
/// that was at `toOffset` (0…count).
export function moveOffsets<T>(items: readonly T[], offsets: readonly number[], toOffset: number): T[] {
  const set = new Set(offsets)
  const moving = items.filter((_, index) => set.has(index))
  const rest = items.filter((_, index) => !set.has(index))
  const before = [...set].filter((index) => index < toOffset).length
  rest.splice(Math.max(0, Math.min(rest.length, toOffset - before)), 0, ...moving)
  return rest
}

/// Drag and drop: the exits with `ids` before the row that was at `toOffset`.
export function moveExits(plan: TrainingPlan, ids: Iterable<string>, toOffset: number, fixed = 0): TrainingPlan {
  const offsets = selectedIndices(plan, ids)
  if (!offsets.length || offsets[0] < fixed) return plan
  const exits = moveOffsets(plan.exits, offsets, Math.min(Math.max(fixed, toOffset), plan.exits.length))
  if (exits.every((exit, index) => exit === plan.exits[index])) return plan
  return renumbered(plan, exits)
}

/// «Выше» / «Ниже»: the selected block one row up or down.
export function shiftExits(plan: TrainingPlan, selection: Iterable<string>, delta: -1 | 1, fixed = 0): TrainingPlan | null {
  if (!canShift(plan, selection, delta, fixed)) return null
  const indices = selectedIndices(plan, selection)
  const destination = delta < 0 ? indices[0] - 1 : indices[indices.length - 1] + 2
  return renumbered(plan, moveOffsets(plan.exits, indices, destination))
}

export function canShift(plan: TrainingPlan, selection: Iterable<string>, delta: -1 | 1, fixed = 0): boolean {
  const indices = selectedIndices(plan, selection)
  if (!indices.length || indices[0] < fixed) return false
  return delta < 0 ? indices[0] > fixed : indices[indices.length - 1] < plan.exits.length - 1
}

// MARK: - Triggers and conditions of one exit

export function addTrigger(plan: TrainingPlan, id: string, text: string): TrainingPlan {
  const trigger = text.trim()
  const exit = plan.exits.find((item) => item.id === id)
  if (!exit || trigger === '' || exit.triggers.includes(trigger)) return plan
  return updateExit(plan, id, { triggers: [...exit.triggers, trigger] })
}

export function removeTrigger(plan: TrainingPlan, id: string, index: number): TrainingPlan {
  const exit = plan.exits.find((item) => item.id === id)
  if (!exit) return plan
  return updateExit(plan, id, { triggers: exit.triggers.filter((_, other) => other !== index) })
}

/// The conditions the editor lists for an exit: what `TrainingPlan.earlyEntries` gives, «Встала → сразу» of «ИЛИ до
/// вставания» too.
export function editableEntries(plan: TrainingPlan, exit: PlannedExit): EarlyEntry[] {
  return TrainingPlan.earlyEntries(plan, exit)
}

/// An edit of the exit's conditions (`editableEntries` in, the new list out). The common conditions it shows become
/// its own copy first (`detachEarlyEntries`): the change is for this exit alone, the other exits keep the common ones.
export function editEarlyEntries(plan: TrainingPlan, id: string, edit: (entries: EarlyEntry[]) => EarlyEntry[]): TrainingPlan {
  const index = plan.exits.findIndex((exit) => exit.id === id)
  if (index < 0) return plan
  const detached = TrainingPlan.detachEarlyEntries(plan, index)
  return updateExit(detached, id, { earlyEntries: edit(detached.exits[index].earlyEntries), usesCommonEarlyEntries: false })
}

/// «Общие условия» of one exit: on — the plan's common conditions instead of its own; off — none.
export function setUsesCommonEntries(plan: TrainingPlan, id: string, value: boolean): TrainingPlan {
  return updateExit(plan, id, { earlyEntries: [], usesCommonEarlyEntries: value })
}

/// A new common break; own breaks that now equal it become common again (as `PlanParser` reads them).
export function setDefaultBreak(plan: TrainingPlan, value: number): TrainingPlan {
  return {
    ...plan,
    defaultBreak: value,
    exits: plan.exits.map((exit) => (exit.breakAfter === value ? { ...exit, breakAfter: null } : exit)),
  }
}

/// «Сделать все по 2 мин»: every exit follows the common break. `taken`: the own breaks it took away, by exit.
export function makeBreaksCommon(plan: TrainingPlan): { plan: TrainingPlan; taken: Map<string, number> } {
  const taken = new Map(plan.exits.flatMap((exit) => (exit.breakAfter === null ? [] : [[exit.id, exit.breakAfter] as const])))
  return { plan: { ...plan, exits: plan.exits.map((exit) => (exit.breakAfter === null ? exit : { ...exit, breakAfter: null })) }, taken }
}

/// The own breaks `makeBreaksCommon` took away that are still common now, for «Вернуть: …».
export function restorableBreaks(plan: TrainingPlan, taken: ReadonlyMap<string, number>): { id: string; number: number; value: number }[] {
  return plan.exits.flatMap((exit) => {
    const value = taken.get(exit.id)
    return exit.breakAfter !== null || value === undefined || value === plan.defaultBreak ? [] : [{ id: exit.id, number: exit.number, value }]
  })
}

/// «Вернуть»: those breaks back on their exits.
export function restoreOwnBreaks(plan: TrainingPlan, taken: ReadonlyMap<string, number>): TrainingPlan {
  const values = new Map(restorableBreaks(plan, taken).map((item) => [item.id, item.value]))
  return { ...plan, exits: plan.exits.map((exit) => (values.has(exit.id) ? { ...exit, breakAfter: values.get(exit.id)! } : exit)) }
}

/// The break after one exit set from the editor: the common value means «как у всех».
export function setBreakAfter(plan: TrainingPlan, id: string, value: number | null): TrainingPlan {
  return updateExit(plan, id, { breakAfter: value === plan.defaultBreak ? null : value })
}

/// The schedule's date (epoch ms, noon local time) ↔ `<input type="date">` ("2026-10-04").
export function dateInputValue(ms: number | null, now = Date.now()): string {
  const date = new Date(ms ?? now)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function dateFromInput(value: string): number | null {
  const match = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0)
  date.setFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isFinite(date.getTime()) ? date.getTime() : null
}

/// Minutes and seconds editing of the duration editor: steps of 5 s below a minute, 30 s from a minute up.
export function stepDuration(total: number, direction: 1 | -1, step = 5): number {
  if (direction > 0) return total + (total >= 60 ? 30 : step)
  return Math.max(0, total - (total > 60 ? 30 : step))
}

export function withMinutes(total: number, minutes: number): number {
  return Math.max(0, Math.min(120, Math.trunc(minutes))) * 60 + (total % 60)
}

export function withSeconds(total: number, seconds: number): number {
  return Math.floor(total / 60) * 60 + Math.max(0, Math.min(59, Math.trunc(seconds)))
}
