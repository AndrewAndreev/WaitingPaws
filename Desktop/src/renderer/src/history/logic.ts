// Pure logic of the History page (port of MacHistoryModel / MacHistoryProgress / MacHistoryExitStrip numbers):
// one row type for trainings and recordings, filtering, sorting, the progress figures and the chart's scales.
// No React, no window: unit-tested in test/history.test.ts.
import { formatDate } from '@core/localization'
import { TrainingPlan } from '@core/models'
import { ExitResult, SessionLogFormatter, type SessionEvent, type TrainingRecord } from '@core/sessionLog'

const DAY = 86_400_000
const HOUR = 3_600_000

// MARK: - Rows

export type HistoryKind = 'record' | 'clip'
export type Scope = 'all' | 'trainings' | 'clips'
export type Period = 'fourWeeks' | 'threeMonths' | 'all'

/// A recording without a training (as `history.list` returns it).
export interface ClipFile {
  fileName: string
  date: number
  size: number
}

/// What is known about a video file. `exists: null` — not checked yet; sizes and lengths arrive later.
export interface VideoInfo {
  fileName: string
  exists: boolean | null
  bytes: number | null
  /// Seconds; `null` until the file's metadata is read.
  duration: number | null
}

/// One line of the table: a training (its log, maybe with a video) or a recording made without one.
export interface HistoryRow {
  kind: HistoryKind
  /// Record id or clip file name (what `historySelection.id` holds).
  id: string
  record: TrainingRecord | null
  clip: ClipFile | null
  /// The video, if its file is (or may be) on disk.
  video: VideoInfo | null
  date: number
  title: string
  trainers: string
}

export function rowKey(kind: HistoryKind, id: string): string {
  return `${kind}:${id}`
}

export function keyOf(row: Pick<HistoryRow, 'kind' | 'id'>): string {
  return rowKey(row.kind, row.id)
}

// MARK: - Record numbers

/// Longest successful stay behind the door, seconds (false starts don't count).
export function longestStay(record: TrainingRecord): number {
  let best = 0
  for (const result of record.results) if (!result.falseStart) best = Math.max(best, ExitResult.awayDuration(result))
  return best
}

/// The successful exit that lasted longest behind the door: next to its time goes its own plan («0:50  1:00»), not the
/// longest one of the schedule.
export function longestResult(record: TrainingRecord): ExitResult | null {
  let best: ExitResult | null = null
  for (const result of record.results) {
    if (!result.falseStart && (!best || ExitResult.awayDuration(result) > ExitResult.awayDuration(best))) best = result
  }
  return best
}

/// The plan the longest stay is held against, seconds.
export function planOfLongest(record: TrainingRecord): number {
  return longestResult(record)?.plannedDuration ?? longestPlanned(record)
}

/// The longest stay fell short of its plan (whole seconds): only then the table shows the plan beside it.
export function longestFellShort(record: TrainingRecord): boolean {
  return Math.floor(longestStay(record)) < Math.floor(planOfLongest(record))
}

/// Longest exit in the trainer's plan, seconds.
export function longestPlanned(record: TrainingRecord): number {
  return record.plan.exits.reduce((best, exit) => Math.max(best, exit.duration), 0)
}

export function completedExits(record: TrainingRecord): number {
  return record.results.filter((result) => !result.falseStart).length
}

export function falseStarts(record: TrainingRecord): number {
  return record.results.filter((result) => result.falseStart).length
}

/// Seconds.
export function recordDuration(record: TrainingRecord): number {
  return (record.finishedAt - record.startedAt) / 1000
}

/// When the recording of this training began: its «Запись включена» event (the one naming its file, else the
/// first), else the start of the training. Offsets into the video are `time − recordingStart`.
export function recordingStart(record: TrainingRecord): number {
  const starts = record.events.filter((event) => event.kind === 'recordingStarted')
  const own = starts.find((event) => event.detail !== null && event.detail === record.recordingFileName) ?? starts[0]
  return own?.time ?? record.startedAt
}

/// Seconds into the recording where an exit begins (never negative).
export function exitOffset(record: TrainingRecord, result: ExitResult): number {
  return Math.max(0, (result.startedAt - recordingStart(record)) / 1000)
}

// MARK: - Marks from behind the door

export interface ExitMark {
  id: string
  /// Epoch ms.
  time: number
  /// «легла», as it was marked.
  words: string
  /// «легла на 0:11»: the moment from behind the door.
  text: string
}

/// What the owner marked from behind the door during this attempt, worded as the log words it
/// (`SessionLogFormatter.observations`, in that order).
export function exitMarks(record: TrainingRecord, result: ExitResult): ExitMark[] {
  const texts = SessionLogFormatter.observations(result, record)
  return record.events
    .filter((event) => event.kind === 'note' && event.observed && event.exitNumber === result.number && event.attempt === result.attempt && event.detail)
    .map((event, index) => ({ id: event.id, time: event.time, words: event.detail!, text: texts[index] ?? event.detail! }))
}

/// The free notes: the marks from behind the door stand under their exits.
export function freeNotes(record: TrainingRecord): SessionEvent[] {
  return record.events.filter((event) => event.kind === 'note' && !event.observed && event.detail)
}

export type MarkTone = 'bark' | 'yellow' | 'green' | 'plain'

const barkWords = ['barked', 'залаяла', 'went quiet', 'замолчала']

/// The colour of a mark (`SessionTimelineView.color`): barking and the quiet after it red, a condition its trainer's
/// 🟡 / 🟢 (found by its words, on its exit first), else the plain condition's blue.
export function markTone(words: string, exitNumber: number, plan: TrainingPlan): MarkTone {
  const wanted = words.toLowerCase()
  if (barkWords.includes(wanted)) return 'bark'
  const exits = [...plan.exits.filter((exit) => exit.number === exitNumber), ...plan.exits.filter((exit) => exit.number !== exitNumber)]
  for (const exit of exits) {
    const entry = TrainingPlan.earlyEntries(plan, exit).find((item) => item.event.toLowerCase() === wanted)
    if (entry) return entry.tone
  }
  return 'plain'
}

// MARK: - Building rows

/// Every training and recording, unsorted. A training's video is listed only once its file is known to exist
/// (or while that is still being checked); clips are files by definition.
export function buildRows(records: readonly TrainingRecord[], clips: readonly ClipFile[], videos: ReadonlyMap<string, VideoInfo>, untitled: string): HistoryRow[] {
  const rows: HistoryRow[] = []
  for (const record of records) {
    const name = record.recordingFileName
    const info = name ? videos.get(name) ?? { fileName: name, exists: null, bytes: null, duration: null } : null
    rows.push({
      kind: 'record',
      id: record.id,
      record,
      clip: null,
      video: info && info.exists !== false ? info : null,
      date: record.startedAt,
      title: record.plan.title.trim(),
      trainers: record.plan.trainers,
    })
  }
  for (const clip of clips) {
    const info = videos.get(clip.fileName)
    rows.push({
      kind: 'clip',
      id: clip.fileName,
      record: null,
      clip,
      video: { fileName: clip.fileName, exists: true, bytes: info?.bytes ?? clip.size, duration: info?.duration ?? null },
      date: clip.date,
      title: untitled,
      trainers: '',
    })
  }
  return rows
}

/// End of the training or of the recording (for "19:12–19:30"); null while a recording's length is unknown.
export function rowEnd(row: HistoryRow): number | null {
  if (row.record) return row.record.finishedAt
  const duration = row.video?.duration
  return duration !== null && duration !== undefined && Number.isFinite(duration) ? row.date + duration * 1000 : null
}

// MARK: - Filtering

/// Case- and diacritic-insensitive text for search (`localizedStandardContains`): «ё» matches «е».
export function foldForSearch(text: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLocaleLowerCase()
}

/// Everything the search field looks at: title, trainers, file name and the date in several spellings.
export function searchText(row: HistoryRow): string {
  return [
    row.title,
    row.trainers,
    row.video?.fileName ?? '',
    formatDate(row.date, 'EEdMMM'),
    formatDate(row.date, 'EEEEdMMMM'),
    formatDate(row.date, 'ddMMyyyy'),
    formatDate(row.date, 'jmm'),
  ].join(' ')
}

export function filterRows(rows: readonly HistoryRow[], scope: Scope, query: string): HistoryRow[] {
  const needle = foldForSearch(query.trim())
  return rows.filter((row) => {
    if (scope === 'trainings' && row.kind !== 'record') return false
    if (scope === 'clips' && row.kind !== 'clip') return false
    return needle === '' || foldForSearch(searchText(row)).includes(needle)
  })
}

// MARK: - Sorting

export type SortKey = 'date' | 'title' | 'exits' | 'longest'

export interface Sort {
  key: SortKey
  descending: boolean
}

export const defaultSort: Sort = { key: 'date', descending: true }

/// Text columns start A→Z, numbers and dates start with the biggest (the longest stay, the newest training), as in
/// Explorer.
export function nextSort(current: Sort, key: SortKey): Sort {
  if (current.key === key) return { key, descending: !current.descending }
  return { key, descending: key !== 'title' }
}

/// Sort value of a row; −1 puts recordings without a log after the trainings (as on the Mac).
export function sortValue(row: HistoryRow, key: SortKey): number | string {
  const record = row.record
  switch (key) {
    case 'date':
      return row.date
    case 'title':
      return row.title
    case 'exits':
      return record ? completedExits(record) : -1
    case 'longest':
      return record ? longestStay(record) : -1
  }
}

export function sortRows(rows: readonly HistoryRow[], sort: Sort, locale?: string): HistoryRow[] {
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true })
  const direction = sort.descending ? -1 : 1
  return [...rows].sort((a, b) => {
    const x = sortValue(a, sort.key)
    const y = sortValue(b, sort.key)
    const order = typeof x === 'string' && typeof y === 'string' ? collator.compare(x, y) : (x as number) - (y as number)
    // Ties: newest first, whatever the column.
    return order !== 0 ? order * direction : b.date - a.date
  })
}

/// The row that takes over the selection when `removed` goes away: the next one, or the previous at the end.
export function neighbourAfterRemoval(visible: readonly HistoryRow[], removedKey: string): HistoryRow | null {
  const index = visible.findIndex((row) => keyOf(row) === removedKey)
  if (index < 0) return null
  const rest = visible.filter((row) => keyOf(row) !== removedKey)
  return rest.length ? rest[Math.min(index, rest.length - 1)] : null
}

// MARK: - Columns

export interface ColumnSpec<K extends string = string> {
  key: K
  /// Below it the column gives nothing away while the others still can, px.
  min: number
  ideal: number
}

/// Widths of the table's columns, px (whole, filling `width`): their ideal ones with the rest shared out equally, as
/// SwiftUI's `Table`; in a narrow window each gives way in proportion to what it has above its minimum.
export function columnWidths(columns: readonly ColumnSpec[], width: number): number[] {
  const ideal = columns.reduce((sum, column) => sum + column.ideal, 0)
  const min = columns.reduce((sum, column) => sum + column.min, 0)
  const exact = columns.map((column) => {
    if (width >= ideal) return column.ideal + (width - ideal) / columns.length
    if (width >= min) return column.min + ((column.ideal - column.min) * (width - min)) / Math.max(1, ideal - min)
    return (column.min * width) / min
  })
  // Rounded by their edges, so that they add up.
  let edge = 0
  return exact.map((value) => {
    const start = Math.round(edge)
    edge += value
    return Math.round(edge) - start
  })
}

// MARK: - Progress (figures and chart)

export const PERIOD_DAYS: Record<Period, number | null> = { fourWeeks: 28, threeMonths: 91, all: null }

export function startOfDay(ms: number): number {
  const date = new Date(ms)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function addDays(ms: number, days: number): number {
  const date = new Date(ms)
  date.setDate(date.getDate() + days)
  return date.getTime()
}

function addMonths(ms: number, months: number): number {
  const date = new Date(ms)
  date.setMonth(date.getMonth() + months)
  return date.getTime()
}

export interface Progress {
  /// Trainings of the period, oldest first.
  sessions: TrainingRecord[]
  /// The training with the longest exit ever, whatever the period (null until the dog has stayed out at all).
  longestEver: TrainingRecord | null
  domain: [number, number]
  includesFirstTraining: boolean
  first: TrainingRecord | null
  /// How much longer the dog stays behind the door now than at the start of the period (whole seconds).
  gain: number | null
}

export function progress(records: readonly TrainingRecord[], period: Period): Progress {
  const all = [...records].sort((a, b) => a.startedAt - b.startedAt)
  let longestEver: TrainingRecord | null = null
  for (const record of all) if (longestStay(record) > (longestEver ? longestStay(longestEver) : 0)) longestEver = record
  const newest = all.length ? all[all.length - 1].startedAt : Date.now()
  const end = Math.max(startOfDay(newest) + 12 * HOUR, newest)
  const days = PERIOD_DAYS[period]
  const start = days !== null ? addDays(startOfDay(newest), -days) : startOfDay(all[0]?.startedAt ?? newest) - 12 * HOUR
  const sessions = all.filter((record) => record.startedAt >= start)
  const first = sessions[0] ?? null
  const best = sessions.reduce((value, record) => Math.max(value, longestStay(record)), 0)
  return {
    sessions,
    longestEver,
    domain: [start, end + 12 * HOUR],
    includesFirstTraining: first !== null && first.id === all[0]?.id,
    first,
    gain: sessions.length > 1 && first ? Math.floor(best) - Math.floor(longestStay(first)) : null,
  }
}

/// Until a period is picked (`HistoryPeriod.compact`): the whole history while it fits in four weeks (a new dog's few
/// trainings fill the chart instead of huddling at its right edge), the last four weeks once they hold a trend.
export function compactPeriod(records: readonly TrainingRecord[]): Period {
  const recent = progress(records, 'fourWeeks')
  return recent.includesFirstTraining || recent.sessions.length < 3 ? 'all' : 'fourWeeks'
}

/// Top of the y axis and the step of its labels: round clock values, at most six of them.
export function yAxis(sessions: readonly TrainingRecord[]): { max: number; step: number } {
  const top = sessions.reduce((value, record) => Math.max(value, longestStay(record), longestPlanned(record)), 0)
  const steps = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]
  const step = steps.find((candidate) => (top * 1.08) / candidate <= 6) ?? 7200
  return { max: Math.max(step * 2, Math.ceil((top * 1.08) / step) * step), step }
}

/// Date labels (left-aligned to their day), about `labels` of them for a month, every two weeks for a quarter, monthly
/// beyond; none so close to the right edge that it would be cut off.
export function xAxisValues(domain: [number, number], labels = 7): number[] {
  const [lower, upper] = domain
  const days = (upper - lower) / DAY
  const first = startOfDay(lower + DAY - 1)
  const next =
    days <= 40 ? (ms: number) => addDays(ms, Math.max(1, Math.round(days / labels)))
    : days <= 120 ? (ms: number) => addDays(ms, days / 14 <= labels + 1 ? 14 : 28)
    : (ms: number) => addMonths(ms, Math.max(1, Math.ceil(days / 30 / labels)))
  const lastAllowed = upper - days * DAY * 0.06
  const values: number[] = []
  for (let date = first; date <= lastAllowed && values.length < 100; date = next(date)) values.push(date)
  return values
}

/// Linear scale helper.
export function scale(domain: [number, number], range: [number, number]): (value: number) => number {
  const [d0, d1] = domain
  const [r0, r1] = range
  const span = d1 - d0 || 1
  return (value) => r0 + ((value - d0) / span) * (r1 - r0)
}

/// Straight lines between the points: a curve drew values between the trainings that none of them had.
export function linePath(points: readonly [number, number][]): string {
  return points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${round(x)},${round(y)}`).join('')
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}

/// Index of the point closest to `x` horizontally, within `radius` pixels.
export function nearestIndex(xs: readonly number[], x: number, radius = 24): number | null {
  let best: number | null = null
  let distance = Infinity
  xs.forEach((value, index) => {
    const d = Math.abs(value - x)
    if (d < distance) {
      distance = d
      best = index
    }
  })
  return best !== null && distance <= radius ? best : null
}

// MARK: - Exit strip

export type StripKind = 'walk' | 'away' | 'falseStart' | 'rest'

export interface StripSegment {
  id: string
  /// Seconds from the strip's start.
  start: number
  end: number
  kind: StripKind
  exit: number
}

/// The training laid along its recording (or along itself without one): walks to the door, time behind it,
/// false starts, breaks. `base` is the clock time of offset 0, `total` the strip's length in seconds.
export function stripSegments(record: TrainingRecord, base: number, total: number): StripSegment[] {
  const segments: StripSegment[] = []
  for (const result of record.results) {
    const start = (result.startedAt - base) / 1000
    const left = ((result.leftAt ?? result.endedAt) - base) / 1000
    const end = (result.endedAt - base) / 1000
    const common = { exit: result.number }
    segments.push({ id: result.id + 'w', start, end: left, kind: 'walk', ...common })
    if (result.leftAt !== null || result.falseStart) {
      segments.push({ id: result.id + 'a', start: left, end, kind: result.falseStart ? 'falseStart' : 'away', ...common })
    }
    if (result.actualBreak !== null) segments.push({ id: result.id + 'r', start: end, end: end + result.actualBreak, kind: 'rest', ...common })
  }
  return segments.filter((segment) => segment.end > 0 && segment.start < total)
}

export interface StripMark {
  id: string
  /// Seconds from the strip's start.
  offset: number
  tone: MarkTone
  exit: number
  attempt: number
  /// «легла на 0:43».
  text: string
}

/// What the owner marked from behind the door, as dots on the strip.
export function stripMarks(record: TrainingRecord, base: number, total: number): StripMark[] {
  return record.results
    .flatMap((result) =>
      exitMarks(record, result).map((mark) => ({
        id: mark.id,
        offset: (mark.time - base) / 1000,
        tone: markTone(mark.words, result.number, record.plan),
        exit: result.number,
        attempt: result.attempt,
        text: mark.text,
      })),
    )
    .filter((mark) => mark.offset >= 0 && mark.offset <= total)
}

/// Clock labels on round minutes, at least `minGap` px apart: offsets in seconds from `base`.
export function stripTicks(base: number, total: number, width: number, minGap = 56): number[] {
  if (total <= 0 || width <= 0) return []
  const steps = [60, 120, 300, 600, 900, 1800, 3600]
  const step = steps.find((candidate) => width * (candidate / Math.max(1, total)) >= minGap) ?? 7200
  const baseSeconds = base / 1000
  const first = Math.ceil(baseSeconds / step) * step - baseSeconds
  const ticks: number[] = []
  for (let offset = first; offset <= total; offset += step) {
    if (offset > step * 0.3 && total - offset > step * 0.3) ticks.push(offset)
  }
  return ticks
}

/// A break worth highlighting: more than 15 s off the plan (as the log text does).
export function breakIsOff(result: ExitResult): boolean {
  return result.actualBreak !== null && Math.abs(result.actualBreak - result.plannedBreak) > 15
}
