// History page logic (port of MacHistoryModel / MacHistoryProgress / MacHistoryExitStrip numbers).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EarlyEntry, ExitResult, PlannedExit, SessionEvent, TrainingPlan, TrainingRecord, setCoreLanguage } from '@core/index'
import { setLanguage } from '@shared/i18n'
import {
  buildRows,
  columnWidths,
  compactPeriod,
  exitMarks,
  exitOffset,
  filterRows,
  foldForSearch,
  freeNotes,
  keyOf,
  linePath,
  longestFellShort,
  longestPlanned,
  longestStay,
  markTone,
  nearestIndex,
  neighbourAfterRemoval,
  nextSort,
  planOfLongest,
  progress,
  recordingStart,
  rowEnd,
  scale,
  sortRows,
  stripMarks,
  stripSegments,
  stripTicks,
  xAxisValues,
  yAxis,
  type ClipFile,
  type HistoryRow,
  type VideoInfo,
} from '../src/renderer/src/history/logic'
import { dateText, falseStartsText, whenText } from '../src/renderer/src/history/format'
import { exitList, exitsIn, recordingReport, recordingSpans } from '../src/renderer/src/history/report'

/// A training on `day` (local time) whose exits stayed `stays` seconds behind the door; `falseAt` adds a false
/// start before that exit.
function training(day: Date, stays: number[], options: { falseAt?: number; title?: string; trainers?: string; video?: string; recordingAt?: number } = {}): TrainingRecord {
  const start = day.getTime()
  const plan = TrainingPlan.make({
    title: options.title ?? 'Тренировка',
    trainers: options.trainers ?? '',
    exits: stays.map((duration, index) => PlannedExit.make({ number: index + 1, duration: Math.max(1, duration - 1) })),
  })
  let now = start
  const results: ExitResult[] = []
  stays.forEach((stay, index) => {
    if (options.falseAt === index) {
      results.push(ExitResult.make({ number: index + 1, attempt: 1, plannedDuration: stay, untilStanding: false, startedAt: now, leftAt: now + 5000, endedAt: now + 8000, falseStart: true, plannedBreak: 120, actualBreak: 60 }))
      now += 68_000
    }
    const attempt = options.falseAt === index ? 2 : 1
    results.push(ExitResult.make({ number: index + 1, attempt, plannedDuration: stay, untilStanding: false, startedAt: now, leftAt: now + 5000, endedAt: now + 5000 + stay * 1000, falseStart: false, plannedBreak: 120, actualBreak: 120 }))
    now += 5000 + stay * 1000 + 120_000
  })
  const events = options.recordingAt !== undefined ? [SessionEvent.make({ time: start + options.recordingAt * 1000, kind: 'recordingStarted', detail: options.video ?? null })] : []
  return TrainingRecord.make({ plan, startedAt: start, finishedAt: now, events, results, recordingFileName: options.video ?? null })
}

describe('History', () => {
  const useLanguage = (language: 'ru' | 'en') => {
    setCoreLanguage(language)
    setLanguage(language)
  }
  beforeEach(() => useLanguage('ru'))
  afterEach(() => useLanguage('ru'))

  it('counts the longest stay without false starts and the plan', () => {
    const record = training(new Date(2026, 8, 6, 18, 4), [10, 30, 15], { falseAt: 1 })
    expect(longestStay(record)).toBe(30)
    expect(longestPlanned(record)).toBe(29)
    // The false start (3 s away) is not a record.
    const onlyFalse = training(new Date(2026, 8, 6, 18, 4), [0], { falseAt: 0 })
    expect(longestStay(onlyFalse)).toBe(0)
  })

  it('holds the longest stay against the plan of its own exit', () => {
    const record = training(new Date(2026, 8, 6), [10, 30, 15])
    // As planned (whole seconds): the table shows the stay alone.
    expect(planOfLongest(record)).toBe(30)
    expect(longestFellShort(record)).toBe(false)
    record.results[1].plannedDuration = 60
    record.results[2].plannedDuration = 300
    expect(planOfLongest(record)).toBe(60)
    expect(longestFellShort(record)).toBe(true)
    // No exit done yet: the schedule's longest one.
    expect(planOfLongest({ ...record, results: [] })).toBe(29)
  })

  it('offsets exits from the start of the recording', () => {
    const record = training(new Date(2026, 9, 2, 18, 36), [10, 20], { video: 'a.mp4', recordingAt: 3 })
    expect(recordingStart(record)).toBe(record.startedAt + 3000)
    expect(exitOffset(record, record.results[0])).toBe(0)
    expect(exitOffset(record, record.results[1])).toBe((record.results[1].startedAt - record.startedAt - 3000) / 1000)
    // Without a «Запись включена» event the training's start is the video's.
    expect(recordingStart(training(new Date(2026, 9, 2), [5]))).toBe(new Date(2026, 9, 2).getTime())
  })

  it('builds rows for trainings and clips, hiding missing videos', () => {
    const withVideo = training(new Date(2026, 9, 2, 18, 0), [10], { video: 'a.mp4' })
    const gone = training(new Date(2026, 9, 1, 18, 0), [10], { video: 'gone.mp4' })
    const clip: ClipFile = { fileName: 'clip.mp4', date: new Date(2026, 9, 3, 12, 0).getTime(), size: 1000 }
    const videos = new Map<string, VideoInfo>([
      ['gone.mp4', { fileName: 'gone.mp4', exists: false, bytes: null, duration: null }],
      ['clip.mp4', { fileName: 'clip.mp4', exists: true, bytes: 2000, duration: 65 }],
    ])
    const rows = buildRows([withVideo, gone], [clip], videos, 'Запись без тренировки')
    expect(rows.map((row) => row.kind)).toEqual(['record', 'record', 'clip'])
    expect(rows[0].video?.fileName).toBe('a.mp4')
    expect(rows[1].video).toBeNull()
    expect(rows[2].title).toBe('Запись без тренировки')
    expect(rows[2].video?.bytes).toBe(2000)
    expect(rowEnd(rows[2])).toBe(clip.date + 65_000)
    expect(keyOf(rows[2])).toBe('clip:clip.mp4')
  })

  it('filters by scope and searches title, trainers, file and date', () => {
    const rows = buildRows(
      [training(new Date(2026, 9, 2, 18, 36), [10], { title: 'Тренировка на пятницу', trainers: 'Аня / Марк' }), training(new Date(2026, 8, 30, 19, 12), [10], { title: 'Тренировка на среду', trainers: 'Марк' })],
      [{ fileName: '2026-10-04_19-53.mp4', date: new Date(2026, 9, 4, 19, 53).getTime(), size: 1 }],
      new Map(),
      'Запись без тренировки',
    )
    expect(filterRows(rows, 'all', '').length).toBe(3)
    expect(filterRows(rows, 'trainings', '').length).toBe(2)
    expect(filterRows(rows, 'clips', '').map((row) => row.kind)).toEqual(['clip'])
    expect(filterRows(rows, 'all', 'аня').length).toBe(1)
    expect(filterRows(rows, 'all', '  ПЯТНИЦ ').length).toBe(1)
    expect(filterRows(rows, 'all', '19-53').length).toBe(1)
    expect(filterRows(rows, 'all', 'сент').length).toBe(1)
    expect(filterRows(rows, 'trainings', '19-53').length).toBe(0)
    expect(foldForSearch('Ёлка')).toBe('елка')
  })

  it('sorts by any column, trainings before recordings without a log', () => {
    const a = training(new Date(2026, 9, 2, 18, 36), [150], { title: 'Б' })
    const b = training(new Date(2026, 8, 30, 9, 12), [30, 60], { title: 'а', falseAt: 0 })
    const rows = buildRows([a, b], [{ fileName: 'c.mp4', date: new Date(2026, 9, 4).getTime(), size: 5 }], new Map(), 'Запись')
    const order = (key: Parameters<typeof nextSort>[1], descending: boolean) => sortRows(rows, { key, descending }).map((row) => row.id)
    expect(order('date', true)).toEqual(['c.mp4', a.id, b.id])
    expect(order('longest', true)).toEqual([a.id, b.id, 'c.mp4'])
    expect(order('exits', true)).toEqual([b.id, a.id, 'c.mp4'])
    expect(sortRows(rows, { key: 'title', descending: false }, 'ru').map((row) => row.title)).toEqual(['а', 'Б', 'Запись'])
    expect(nextSort({ key: 'date', descending: true }, 'date')).toEqual({ key: 'date', descending: false })
    expect(nextSort({ key: 'date', descending: true }, 'longest')).toEqual({ key: 'longest', descending: true })
    expect(nextSort({ key: 'date', descending: true }, 'title')).toEqual({ key: 'title', descending: false })
  })

  it('hands the selection to the next row after a delete', () => {
    const rows = [1, 2, 3].map((n) => ({ kind: 'clip', id: String(n) }) as HistoryRow)
    expect(neighbourAfterRemoval(rows, 'clip:2')?.id).toBe('3')
    expect(neighbourAfterRemoval(rows, 'clip:3')?.id).toBe('2')
    expect(neighbourAfterRemoval([rows[0]], 'clip:1')).toBeNull()
    expect(neighbourAfterRemoval(rows, 'clip:9')).toBeNull()
  })

  it('computes the progress figures of a period', () => {
    const records = [
      training(new Date(2026, 8, 6, 18, 4), [5, 7], { falseAt: 1 }),
      training(new Date(2026, 8, 20, 12, 30), [30, 46]),
      training(new Date(2026, 9, 2, 18, 36), [60, 152], { falseAt: 0 }),
    ]
    const all = progress(records, 'all')
    expect(all.sessions.map((record) => record.id)).toEqual(records.map((record) => record.id))
    expect(all.longestEver?.id).toBe(records[2].id)
    expect(all.includesFirstTraining).toBe(true)
    expect(all.gain).toBe(152 - 7)

    // Four weeks back from the newest training's day: Sep 4 onwards.
    const month = progress(records, 'fourWeeks')
    expect(month.sessions.length).toBe(3)
    expect(month.domain[0]).toBe(new Date(2026, 8, 4).getTime())
    // Half a day past the newest training (Oct 2, 18:36).
    expect(month.domain[1]).toBe(new Date(2026, 9, 3, 6, 36).getTime())

    const later = [...records, training(new Date(2026, 10, 15, 10, 0), [100])]
    const recent = progress(later, 'fourWeeks')
    expect(recent.sessions.length).toBe(1)
    expect(recent.includesFirstTraining).toBe(false)
    expect(recent.gain).toBeNull()
    expect(recent.longestEver?.id).toBe(records[2].id)

    const empty = progress([], 'all')
    expect(empty.sessions).toEqual([])
    expect(empty.longestEver).toBeNull()
    expect(empty.gain).toBeNull()
  })

  it('opens on the whole history until four weeks hold a trend of their own', () => {
    const at = (month: number, day: number) => training(new Date(2026, month, day, 18, 0), [10])
    expect(compactPeriod([])).toBe('all')
    expect(compactPeriod([at(8, 6), at(8, 20), at(9, 2)])).toBe('all')
    // An older history, but only two trainings in the last four weeks.
    expect(compactPeriod([at(5, 1), at(8, 20), at(9, 2)])).toBe('all')
    expect(compactPeriod([at(5, 1), at(8, 20), at(8, 27), at(9, 2)])).toBe('fourWeeks')
  })

  it('picks round steps for the y axis', () => {
    expect(yAxis([training(new Date(2026, 9, 2), [152])])).toEqual({ max: 180, step: 30 })
    expect(yAxis([training(new Date(2026, 9, 2), [11])])).toEqual({ max: 15, step: 5 })
    expect(yAxis([])).toEqual({ max: 10, step: 5 })
    expect(yAxis([training(new Date(2026, 9, 2), [3000])])).toEqual({ max: 3600, step: 600 })
  })

  it('places date labels by the length of the range', () => {
    const start = new Date(2026, 8, 4).getTime()
    const end = new Date(2026, 9, 3).getTime()
    const values = xAxisValues([start, end])
    expect(values[0]).toBe(new Date(2026, 8, 4).getTime())
    expect(new Date(values[1]).getDate()).toBe(8)
    expect(values.every((value) => value <= end - 29 * 86_400_000 * 0.06)).toBe(true)
    const quarter = xAxisValues([new Date(2026, 6, 1).getTime(), new Date(2026, 9, 1).getTime()])
    expect(new Date(quarter[1]).getTime() - new Date(quarter[0]).getTime()).toBe(14 * 86_400_000)
    // Up to 16 weeks every two weeks, then every four.
    const longer = xAxisValues([new Date(2026, 5, 1).getTime(), new Date(2026, 5, 1 + 118).getTime()])
    expect(Math.round((longer[1] - longer[0]) / 86_400_000)).toBe(28)
    const year = xAxisValues([new Date(2025, 9, 1).getTime(), new Date(2026, 9, 1).getTime()])
    expect(new Date(year[1]).getMonth() - new Date(year[0]).getMonth()).toBe(2)
  })

  it('scales and draws straight lines', () => {
    const x = scale([0, 10], [100, 200])
    expect(x(5)).toBe(150)
    expect(scale([5, 5], [0, 10])(5)).toBe(0)
    expect(linePath([])).toBe('')
    expect(linePath([[0, 10]])).toBe('M0,10')
    expect(linePath([[0, 10], [10.04, 0], [20, 5.25]])).toBe('M0,10L10,0L20,5.3')
    expect(nearestIndex([10, 50, 90], 55)).toBe(1)
    expect(nearestIndex([10, 50, 90], 72)).toBe(2)
    expect(nearestIndex([10, 50, 90], 120)).toBeNull()
    expect(nearestIndex([], 5)).toBeNull()
  })

  it('lays exits along the recording', () => {
    const record = training(new Date(2026, 9, 2, 18, 0), [10, 20], { falseAt: 1, video: 'a.mp4', recordingAt: 2 })
    const base = recordingStart(record)
    const segments = stripSegments(record, base, 1000)
    expect(segments.filter((segment) => segment.kind === 'away').map((segment) => segment.exit)).toEqual([1, 2])
    expect(segments.filter((segment) => segment.kind === 'falseStart').length).toBe(1)
    const first = segments[0]
    expect(first.kind).toBe('walk')
    expect(first.start).toBe(-2)
    // A video that ends early cuts the strip.
    expect(stripSegments(record, base, 10).every((segment) => segment.start < 10)).toBe(true)
  })

  it('labels the strip on round minutes', () => {
    const base = new Date(2026, 9, 2, 18, 36, 20).getTime()
    const ticks = stripTicks(base, 26 * 60, 330)
    expect(ticks.length).toBeGreaterThan(2)
    for (const offset of ticks) expect(new Date(base + offset * 1000).getMinutes() % 5).toBe(0)
    expect(stripTicks(base, 8, 330)).toEqual([])
    expect(stripTicks(base, 0, 330)).toEqual([])
  })

  it('shares the width out between the columns', () => {
    const columns = [
      { key: 'date', min: 170, ideal: 186 },
      { key: 'title', min: 130, ideal: 196 },
      { key: 'exits', min: 90, ideal: 104 },
      { key: 'longest', min: 96, ideal: 110 },
    ]
    const total = (widths: number[]) => widths.reduce((sum, width) => sum + width, 0)
    // The rest over the ideal widths goes to all of them equally.
    expect(columnWidths(columns, 996)).toEqual([286, 296, 204, 210])
    expect(columnWidths(columns, 596)).toEqual([186, 196, 104, 110])
    expect(columnWidths(columns, 486)).toEqual([170, 130, 90, 96])
    const narrow = columnWidths(columns, 541)
    expect(narrow.every((width, index) => width >= columns[index].min && width <= columns[index].ideal)).toBe(true)
    for (const width of [300, 541, 557, 1001]) expect(total(columnWidths(columns, width))).toBe(width)
  })

  /// A mark from behind the door: `offset` seconds after leaving on `result`.
  const observed = (result: ExitResult, detail: string, offset: number) =>
    SessionEvent.make({ time: result.leftAt! + offset * 1000, kind: 'note', exitNumber: result.number, attempt: result.attempt, detail, observed: true })

  it('puts the marks from behind the door under their attempts', () => {
    const record = training(new Date(2026, 9, 2, 18, 0), [60, 90], { falseAt: 1 })
    const [first, falseStart, second] = record.results
    const free = SessionEvent.make({ time: record.startedAt + 1000, kind: 'note', exitNumber: 1, detail: 'гроза' })
    record.events.push(observed(first, 'легла', 11.6), observed(falseStart, 'залаяла', 2), observed(second, 'легла', 15), observed(second, 'замолчала', 74), free)
    expect(exitMarks(record, first).map((mark) => mark.text)).toEqual(['легла на 0:11'])
    expect(exitMarks(record, falseStart).map((mark) => mark.text)).toEqual(['залаяла на 0:02'])
    expect(exitMarks(record, second).map((mark) => mark.text)).toEqual(['легла на 0:15', 'замолчала на 1:14'])
    expect(freeNotes(record)).toEqual([free])
    useLanguage('en')
    expect(exitMarks(record, first)[0].text).toBe('легла at 0:11')

    const marks = stripMarks(record, record.startedAt, 1000)
    expect(marks.map((mark) => [mark.exit, mark.attempt, mark.tone])).toEqual([[1, 1, 'plain'], [2, 1, 'bark'], [2, 2, 'plain'], [2, 2, 'bark']])
    expect(marks[0].offset).toBeCloseTo(16.6)
    // Only what the strip covers.
    expect(stripMarks(record, record.startedAt, 20).length).toBe(1)
  })

  it('colours a condition as the trainer marked it, on its own exit first', () => {
    const exit = (number: number, tone: 'yellow' | 'green') => PlannedExit.make({ number, duration: 60, earlyEntries: [EarlyEntry.make({ event: 'Легла', tone })], usesCommonEarlyEntries: false })
    const plan = TrainingPlan.make({ exits: [exit(1, 'yellow'), exit(2, 'green'), PlannedExit.make({ number: 3, duration: 60 })] })
    expect(markTone('легла', 1, plan)).toBe('yellow')
    expect(markTone('легла', 2, plan)).toBe('green')
    expect(markTone('легла', 3, plan)).toBe('yellow')
    expect(markTone('встала', 1, plan)).toBe('plain')
    expect(markTone('Залаяла', 1, plan)).toBe('bark')
    expect(markTone('went quiet', 1, plan)).toBe('bark')
  })

  it('writes the date and the line under the title', () => {
    const now = new Date()
    const record = training(new Date(now.getFullYear(), 0, 2, 18, 36), [60, 90], { trainers: 'Аня' })
    const [row] = buildRows([record], [{ fileName: 'c.mp4', date: record.startedAt, size: 1 }], new Map(), 'Запись')
    expect(dateText(record.startedAt)).toMatch(/^[А-Я][а-я], 2 янв\., (18:36|6:36.PM)$/)
    expect(whenText(row).split(' · ').at(-1)).toBe('7 мин')
    // Never «0 с» for a training of a few seconds.
    expect(whenText({ ...row, record: { ...record, finishedAt: record.startedAt + 5000 } })).toMatch(/ · 1 мин$/)
    const [, clip] = buildRows([record], [{ fileName: 'c.mp4', date: record.startedAt, size: 1 }], new Map([['c.mp4', { fileName: 'c.mp4', exists: true, bytes: 1, duration: 600 }]]), 'Запись')
    expect(whenText(clip).split(' · ').length).toBe(2)
    expect([1, 3, 5].map(falseStartsText)).toEqual(['1 фальстарт', '3 фальстарта', '5 фальстартов'])
  })

  it('says how much of the training its video holds', () => {
    const record = training(new Date(2026, 9, 2, 18, 0), [60, 60, 60, 60], { video: 'b.mp4' })
    const clip = (fileName: string): ClipFile => ({ fileName, date: record.startedAt, size: 1 })
    const event = (kind: 'recordingStarted' | 'recordingStopped', time: number, detail: string | null = null) => SessionEvent.make({ time, kind, detail })
    const [, second, third] = record.results

    // On before the training began, no events of its own.
    expect(recordingReport(record, [])).toEqual({ text: 'Запись шла всю тренировку', detail: null, earlierParts: [] })

    // Stopped after the second exit, went on in a new file before the third.
    const broken: TrainingRecord = {
      ...record,
      events: [
        event('recordingStarted', record.startedAt + 2000, 'a.mp4'),
        event('recordingStopped', second.endedAt + 10_000),
        event('recordingStarted', second.endedAt + 40_000, 'b.mp4'),
        event('recordingStopped', record.finishedAt),
      ],
    }
    expect(recordingSpans(broken).map((span) => span.file)).toEqual(['a.mp4', 'b.mp4'])
    expect(recordingSpans(broken).map((span) => exitsIn(broken, span))).toEqual([[1, 2], [3, 4]])
    const report = recordingReport(broken, [clip('a.mp4')])
    expect(report.text).toMatch(/^Запись прерывалась в .+ на 0:30$/)
    expect(report.detail).toBe('В этом видео — выходы 3–4')
    expect(report.earlierParts.map((part) => part.fileName)).toEqual(['a.mp4'])
    expect(report.earlierParts[0].title).toMatch(/^Выходы 1–2 — в записи /)
    // The part was deleted: nowhere to lead to.
    expect(recordingReport(broken, []).earlierParts).toEqual([])

    const late = { ...record, events: [event('recordingStarted', third.startedAt, 'b.mp4')] }
    expect(recordingReport(late, []).text).toMatch(/^Запись началась в /)
    const early = { ...record, events: [event('recordingStarted', record.startedAt, 'b.mp4'), event('recordingStopped', second.startedAt)] }
    expect(recordingReport(early, [])).toMatchObject({ detail: 'В этом видео — выход 1' })
    const none = { ...record, events: [event('recordingStarted', record.finishedAt - 1000, 'b.mp4')] }
    expect(recordingReport(none, []).detail).toBe('В этом видео выходов нет')
  })

  it('lists exits by runs', () => {
    expect(exitList([], true)).toBeNull()
    expect(exitList([5], false)).toBe('выход 5')
    expect(exitList([1, 2, 3, 6], true)).toBe('Выходы 1–3 и 6')
    useLanguage('en')
    expect(exitList([7, 5, 6], false)).toBe('exits 5–7')
  })
})
