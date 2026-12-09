// Port of ExitTimeMarksTests.swift: «4 выход - 50мин - 1ч 10мин - 1ч 30мин», an exit of several times, is the last one
// with the earlier ones as marks.
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DISK_DATES,
  ExitResult,
  PlanParser,
  PlannedExit,
  SYNC_DATES,
  SessionLogFormatter,
  TrainingPlan,
  TrainingSession,
  setCoreLanguage,
} from '@core/index'

describe('Exit time marks', () => {
  beforeEach(() => setCoreLanguage('ru'))

  const exit = (line: string): PlannedExit => {
    const parsed = PlanParser.parseExit(line)
    if (!parsed) throw new Error(`no exit in «${line}»`)
    return parsed
  }

  it('makes three times the last with two marks', () => {
    const parsed = exit('4 выход - 50мин - 1ч 10мин - 1ч 30мин + рюкзак + куртка + ключ')
    expect(parsed.duration).toBe(90 * 60)
    expect(parsed.marks).toEqual([50 * 60, 70 * 60])
    expect(parsed.triggers).toEqual(['рюкзак', 'куртка', 'ключ'])
    expect(PlannedExit.durationDescription(parsed)).toBe('50 мин – 1 ч 30 мин')
    expect(PlannedExit.compactTimeText(parsed)).toBe('50м–90м')
    expect(PlannedExit.shortest(parsed)).toBe(50 * 60)
  })

  it('reads two times in words', () => {
    const parsed = exit('5 выход - 1 час 15 минут - 1 час 30 минут + обувь + куртка + ключ')
    expect(parsed.duration).toBe(90 * 60)
    expect(parsed.marks).toEqual([75 * 60])
  })

  it('reads other ways to write a range', () => {
    expect(exit('3 выход - 45-60 секунд').marks).toEqual([45])
    expect(exit('3 выход - 45-60 секунд').duration).toBe(60)
    expect(exit('3 выход - 45–60 секунд').duration).toBe(60)
    expect(exit('3 выход - 1-1,5 минуты').marks).toEqual([60])
    expect(exit('3 выход - 1-1,5 минуты').duration).toBe(90)
    expect(exit('3 выход - от 45 до 60 секунд').marks).toEqual([45])
    expect(exit('3 выход - от 50 минут до 1 часа 30 минут').marks).toEqual([50 * 60])
    expect(exit('3 выход — 50 мин — 1 ч').duration).toBe(3600)
    expect(exit('Exit 2 - 45-60 seconds').marks).toEqual([45])
    expect(exit('Exit 2 - from 50 min to 1 h 30 min').duration).toBe(90 * 60)
  })

  it('gives several bare numbers the unit at the end', () => {
    // The trainer's 2026-12-09 plan: extended in steps as the dog allows.
    const parsed = exit('4 выход - 25-30-45-60 минут + обувь + сумка/рюкзак + куртка + ключ')
    expect(parsed.duration).toBe(60 * 60)
    expect(parsed.marks).toEqual([25 * 60, 30 * 60, 45 * 60])
    expect(parsed.triggers).toEqual(['обувь', 'сумка/рюкзак', 'куртка', 'ключ'])
    expect(exit('4 выход - 30-45 мин - 1 ч').marks).toEqual([30 * 60, 45 * 60])
    expect(exit('4 выход - 30-45 мин - 1 ч').duration).toBe(3600)
    // No unit anywhere: no range.
    expect(exit('4 выход - 25-30-45').marks).toEqual([])
  })

  it('keeps one time one time', () => {
    const sum = exit('3 выход - 1 мин 30 сек')
    expect(sum.duration).toBe(90)
    expect(sum.marks).toEqual([])
    // The second time no later: not a range, the times add up as before.
    expect(exit('3 выход - 1 мин - 30 сек').duration).toBe(90)
    expect(exit('3 выход - 1 мин - 30 сек').marks).toEqual([])
    // A part that is no time.
    expect(exit('3 выход - 10 секунд - выйти и вернуться').duration).toBe(10)
    expect(exit('3 выход - 10 секунд - выйти и вернуться').marks).toEqual([])
    expect(exit('1 выход - 0 секунд (выйти и сразу вернуться)').marks).toEqual([])
  })

  it('reads a range with «ИЛИ до вставания»', () => {
    const parsed = exit('6 выход - 45 секунд - 1 минута ИЛИ до вставания + куртка')
    expect(parsed.duration).toBe(60)
    expect(parsed.marks).toEqual([45])
    expect(parsed.untilStanding).toBe(true)
    expect(parsed.triggers).toEqual(['куртка'])
  })

  it('estimates the whole schedule from its shortest to its longest', () => {
    const plan = PlanParser.parse(`➡️ Все перерывы 2 минуты
1 выход - 5 секунд
2 выход - 15 секунд + рюкзак + куртка + ключ
3 выход - 1 минута + рюкзак + куртка + ключ
4 выход - 50мин - 1ч 10мин - 1ч 30мин + рюкзак + куртка + ключ
💫 Через 3 минуты можно вызвать лифт`)
    expect(plan.exits.map((item) => item.duration)).toEqual([5, 15, 60, 5400])
    expect(plan.exits[3].marks).toEqual([3000, 4200])
    expect(TrainingPlan.estimatedDuration(plan)).toBe(5 + 15 + 60 + 5400 + 3 * 120)
    expect(TrainingPlan.estimatedShortestDuration(plan)).toBe(5 + 15 + 60 + 3000 + 3 * 120)
  })

  it('drops the marks past a changed time', () => {
    let changed = PlannedExit.make({ number: 1, duration: 5400, marks: [3000, 4200] })
    changed = PlannedExit.withDuration(changed, 4000)
    expect(changed.marks).toEqual([3000])
    changed = PlannedExit.updated(changed, { duration: 6000 })
    expect(changed.marks).toEqual([3000])
    changed = PlannedExit.withDuration(changed, 2000)
    expect(changed.marks).toEqual([])
    expect(PlannedExit.hasMarks(changed)).toBe(false)
    expect(PlannedExit.make({ number: 1, duration: 60, marks: [90, 30, 30, -5] }).marks).toEqual([30])
  })

  it('sends the marks only where there are some', () => {
    const plain = PlannedExit.make({ number: 1, duration: 60 })
    expect(JSON.stringify(PlannedExit.encode(plain))).not.toContain('marks')

    const range = PlannedExit.make({ number: 4, duration: 5400, marks: [3000, 4200] })
    expect(PlannedExit.decode(JSON.parse(JSON.stringify(PlannedExit.encode(range))))).toEqual(range)

    // A plan of a build before marks.
    const old = { id: '6F9619FF-8B86-D011-B42D-00C04FC964FF', number: 1, duration: 10, untilStanding: false }
    expect(PlannedExit.decode(old).marks).toEqual([])
  })

  it('keeps the range in the result', () => {
    const plan = TrainingPlan.make({ exits: [PlannedExit.make({ number: 1, duration: 5400, marks: [3000, 4200] })], defaultBreak: 60 })
    const start = 1_000_000_000
    const session = new TrainingSession(plan, { clock: () => start })
    session.startExit(start)
    session.markBehindDoor(start + 5000)
    // Past the first time the plan still runs: to the last one.
    expect(session.remaining(start + (5 + 3600) * 1000) ?? 0).toBeGreaterThan(1700)
    session.endExit(start + (5 + 3900) * 1000)
    const result = session.results[0]
    expect(result.plannedDuration).toBe(5400)
    expect(result.plannedMarks).toEqual([3000, 4200])
    expect(ExitResult.plannedShortest(result)).toBe(3000)
    expect(ExitResult.plannedText(result)).toBe('50 мин – 1 ч 30 мин')
    expect(ExitResult.plannedClock(result)).toBe('50:00–1:30:00')

    for (const dates of [DISK_DATES, SYNC_DATES]) {
      expect(ExitResult.decode(JSON.parse(JSON.stringify(ExitResult.encode(result, dates))), dates)).toEqual(result)
    }
    const one = { ...result, plannedMarks: [] }
    expect(JSON.stringify(ExitResult.encode(one, DISK_DATES))).not.toContain('plannedMarks')
    // A record of a build before marks.
    const { plannedMarks: _, ...older } = ExitResult.encode(result, DISK_DATES)
    expect(ExitResult.decode(older, DISK_DATES).plannedMarks).toEqual([])
  })

  it('says the range in the log and in a change of the plan', () => {
    const plan = TrainingPlan.make({ exits: [PlannedExit.make({ number: 4, duration: 5400, marks: [3000, 4200] })] })
    let now = 1_000_000_000
    const session = new TrainingSession(plan, { clock: () => now })
    session.markBehindDoor()
    expect(session.events.at(-1)?.detail).toBe('план 50 мин – 1 ч 30 мин')
    now += 4000 * 1000
    session.endExit()
    session.finish()
    expect(SessionLogFormatter.text(session.makeRecord(null))).toContain('4 выход — 50 мин – 1 ч 30 мин: за дверью 1:06:40 ✅')

    // The same time without its marks is a change all the same.
    const edited = { ...plan, exits: [{ ...plan.exits[0], marks: [] }] }
    expect(TrainingPlan.changes(edited, plan)).toEqual(['выход 4: 50 мин – 1 ч 30 мин → 1 ч 30 мин'])
  })

  it('keeps an extra exit without marks', () => {
    const open = PlannedExit.open(5)
    expect(PlannedExit.hasMarks(open)).toBe(false)
    expect(PlannedExit.shortest(open)).toBe(0)
  })
})
