// What of a training its video holds, said in the inspector instead of left to be guessed (the Mac's
// `RecordingReport` with a video): from the record's own «Запись включена / остановлена» events. A new start writes a
// new file, so a part before a break is a recording of its own in the history: `earlierParts` lead to it.
import { plural, t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { coreLocale } from '@core/localization'
import type { TrainingRecord } from '@core/sessionLog'
import { formatTime } from '../model'
import type { ClipFile } from './logic'

/// A stretch the recording was on: from its «Запись включена» (or the training's start, when it was on before it) to
/// its «Запись остановлена» (or the training's end), and the file it went to. Epoch ms.
export interface RecordingSpan {
  start: number
  end: number
  file: string | null
}

export interface EarlierPart {
  fileName: string
  /// «Выходы 1–4 — в записи 18:36», «Начало — в записи 18:36» when no exit is in it.
  title: string
}

export interface RecordingReport {
  /// «Запись шла всю тренировку», «Запись прерывалась в 18:44 на 2:10».
  text: string
  /// For a part only: «В этом видео — выходы 5–7».
  detail: string | null
  earlierParts: EarlierPart[]
}

/// The recording's stretches in the training, oldest first.
export function recordingSpans(record: TrainingRecord): RecordingSpan[] {
  const marks = record.events.filter((event) => event.kind === 'recordingStarted' || event.kind === 'recordingStopped')
  const started = marks.some((event) => event.kind === 'recordingStarted')
  // On before the training began (a recording without one, then a training started): no «включена» of its own.
  const before = marks.length ? marks[0].kind === 'recordingStopped' : record.recordingFileName !== null
  let open: RecordingSpan | null = before ? { start: record.startedAt, end: record.finishedAt, file: started ? null : record.recordingFileName } : null
  const spans: RecordingSpan[] = []
  for (const mark of marks) {
    if (open) spans.push({ ...open, end: mark.time })
    open = mark.kind === 'recordingStarted' ? { start: mark.time, end: record.finishedAt, file: mark.detail } : null
  }
  if (open) spans.push(open)
  return spans
}

/// The exits (numbers, each once) whose time behind the door overlaps the span.
export function exitsIn(record: TrainingRecord, span: RecordingSpan): number[] {
  const numbers: number[] = []
  for (const result of record.results) {
    const from = result.leftAt ?? result.startedAt
    if (Math.min(result.endedAt, span.end) > Math.max(from, span.start) && !numbers.includes(result.number)) numbers.push(result.number)
  }
  return numbers
}

/// «выход 5», «выходы 5–7», «выходы 1–3 и 6» (capitalized: «Выходы 1–4»); null for none.
export function exitList(numbers: readonly number[], capitalized: boolean): string | null {
  if (!numbers.length) return null
  const sorted = [...numbers].sort((a, b) => a - b)
  const runs: string[] = []
  for (let index = 0; index < sorted.length; index++) {
    const start = sorted[index]
    while (sorted[index + 1] === sorted[index] + 1) index += 1
    runs.push(sorted[index] > start ? `${start}–${sorted[index]}` : `${start}`)
  }
  const list = new Intl.ListFormat(coreLocale(), { type: 'conjunction' }).format(runs)
  if (sorted.length === 1) return capitalized ? t('Exit %@', list) : t('exit %@', list)
  return capitalized ? t('Exits %@', list) : t('exits %@', list)
}

/// `clips`: the recordings of their own in the history (a deleted part is not among them).
export function recordingReport(record: TrainingRecord, clips: readonly ClipFile[]): RecordingReport {
  const spans = recordingSpans(record)
  const earlierParts = spans.flatMap((span) => {
    if (!span.file || span.file === record.recordingFileName || !clips.some((clip) => clip.fileName === span.file)) return []
    const list = exitList(exitsIn(record, span), true)
    const time = formatTime(span.start)
    return [{ fileName: span.file, title: list ? t('%@ — in the recording at %@', list, time) : t('The start — in the recording at %@', time) }]
  })
  const video = [...spans].reverse().find((span) => span.file === record.recordingFileName) ?? spans.at(-1) ?? { start: record.startedAt, end: record.finishedAt, file: record.recordingFileName }
  const first = record.results[0]
  const last = record.results.at(-1)
  // The first exit counts from going out of the door, give or take the seconds a recording turned on with the training
  // takes to begin (its «Запись включена» is written when it does).
  const late = first !== undefined && video.start > (first.leftAt ?? first.endedAt) + 15_000
  const early = last !== undefined && video.end < last.endedAt - 1000
  if (spans.length <= 1 && !late && !early) return { text: t('Recorded the whole training'), detail: null, earlierParts }
  let text: string
  if (spans.length > 1) {
    const gaps = spans.slice(1).map((span, index) => ({ at: spans[index].end, length: Math.max(0, span.start - spans[index].end) / 1000 }))
    const total = DurationText.clock(gaps.reduce((sum, gap) => sum + gap.length, 0))
    text = gaps.length === 1
      ? t('Recording paused at %@ for %@', formatTime(gaps[0].at), total)
      : t('Recording paused %@, %@ in all', plural(gaps.length, ['%d time', '%d times'], ['%d раз', '%d раза', '%d раз']), total)
  } else if (late && early) {
    text = t('Recorded %@–%@', formatTime(video.start), formatTime(video.end))
  } else if (late) {
    text = t('Recording started at %@', formatTime(video.start))
  } else {
    text = t('Recording stopped at %@', formatTime(video.end))
  }
  const inVideo = exitList(exitsIn(record, video), false)
  return { text, detail: inVideo ? t('In this video: %@', inVideo) : t('No exits in this video'), earlierParts }
}
