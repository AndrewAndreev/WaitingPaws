// An exit of several times on Windows: the readout counting up, the estimate as a range, the plan's edits keeping the
// marks under the exit's time, the timelines' blocks and the trainer's text highlighting.
import { beforeEach, describe, expect, it } from 'vitest'
import { PlanParser, PlannedExit, TrainingPlan, TrainingSession, setCoreLanguage } from '@core/index'
import { setLanguage } from '@shared/i18n'
import { PlanFormat, updateExit } from '../src/renderer/src/plan/planEdit'
import { classifyLines, highlightLine } from '../src/renderer/src/plan/planText'
import { Timeline, blockChanged, blockHelp, differs, planBlocks, withBlockValue, withOriginalBlock } from '../src/renderer/src/plan/timelineGeometry'
import { LiveSession } from '../src/renderer/src/training/live'
import { markLabel } from '../src/renderer/src/ui/ExitMarksLine'

const text = `Тренировка - Аня - 04.10.2026
➡️ Все перерывы 2 минуты
1 выход - 5 секунд
2 выход - 15 секунд + рюкзак + куртка + ключ
3 выход - 1 минута + рюкзак + куртка + ключ
4 выход - 50мин - 1ч 10мин - 1ч 30мин + рюкзак + куртка + ключ`

beforeEach(() => {
  setCoreLanguage('ru')
  setLanguage('ru')
})

describe('the readout of an exit of several times', () => {
  const plan = TrainingPlan.make({
    exits: [PlannedExit.make({ number: 1, duration: 30 }), PlannedExit.make({ number: 2, duration: 5400, marks: [3000, 4200] })],
  })
  const start = 1_000_000_000
  const away = (exitIndex: number, seconds: number) => {
    const session = new TrainingSession(plan, { clock: () => start })
    const snapshot = { ...session.snapshot, phase: { kind: 'away' as const, exitIndex, since: start, leftAt: start } }
    return new LiveSession(snapshot, start + seconds * 1000, null)
  }

  it('counts up from the door in the plain colour, the extension’s and the overtime’s', () => {
    const early = away(1, 12 * 60 + 20)
    expect(early.countsUp).toBe(true)
    expect(early.timerText).toBe('12:20')
    expect(early.timerCaption).toBe('прошло')
    expect(early.rangeStage).toBe('main')

    const extension = away(1, 58 * 60 + 20)
    expect(extension.timerText).toBe('58:20')
    expect(extension.rangeStage).toBe('extension')
    expect(away(1, 76 * 60 + 40).timerText).toBe('1:16:40')

    const over = away(1, 91 * 60 + 10)
    expect(over.timerText).toBe('1:31:10')
    expect(over.timerCaption).toBe('сверх плана')
    expect(over.rangeStage).toBe('over')
  })

  it('keeps the countdown of an exit of one time', () => {
    const plain = away(0, 10)
    expect(plain.countsUp).toBe(false)
    expect(plain.rangeStage).toBeNull()
    expect(plain.timerText).toBe('0:20')
    expect(plain.timerCaption).toBe('осталось')
    expect(away(0, 35).timerText).toBe('+0:05')
  })

  it('labels the line’s times: the clock under an hour, hours and minutes from it', () => {
    expect([45, 3000, 4200, 5400].map(markLabel)).toEqual(['0:45', '50:00', '1:10', '1:30'])
  })
})

describe('the estimate', () => {
  it('runs from the shortest training to the longest', () => {
    const plan = PlanParser.parse(text)
    expect(PlanFormat.estimate(plan)).toBe('≈ 57–97 мин')
    expect(PlanFormat.approx(1690)).toBe('≈ 28 мин')
    expect(PlanFormat.approx(1690, 1675)).toBe('≈ 28 мин')
    expect(PlanFormat.approx(330, 315)).toBe('≈ 5 мин 15 с – 5 мин 30 с')
    setLanguage('en')
    expect(PlanFormat.estimate(plan)).toBe('≈ 57–97 min')
  })
})

describe('edits keep the marks under the exit’s time', () => {
  const plan = PlanParser.parse(text)
  const exit = plan.exits[3]

  it('in the table', () => {
    expect(updateExit(plan, exit.id, { duration: 4000 }).exits[3].marks).toEqual([3000])
    expect(updateExit(plan, exit.id, { triggers: [] }).exits[3].marks).toEqual([3000, 4200])
    // The editor passes the marks it opened with: a time typed digit by digit gets them back.
    const typed = updateExit(updateExit(plan, exit.id, { duration: 540 }), exit.id, { duration: 5400, marks: exit.marks })
    expect(typed.exits[3].marks).toEqual([3000, 4200])
  })

  it('on the timeline, where a drag brings back what it passed', () => {
    const edge = { index: 3, kind: 'exit' as const }
    const shorter = withBlockValue(plan, plan, edge, 3600)
    expect(shorter.exits[3].marks).toEqual([3000])
    expect(withBlockValue(shorter, plan, edge, 5400).exits[3].marks).toEqual([3000])
    expect(withBlockValue(shorter, plan, edge, 5400, exit.marks).exits[3].marks).toEqual([3000, 4200])

    // The same length without its marks is a change; «Как у тренера» brings both back.
    const lost = withBlockValue(shorter, plan, edge, 5400)
    expect(differs(lost, plan)).toBe(true)
    const block = planBlocks(lost, plan)[6]
    expect(blockChanged(block)).toBe(true)
    expect(blockHelp(block)).toBe('Выход 4 · 50 мин – 1 ч 30 мин · у тренера 50 мин – 1 ч 30 мин')
    const reverted = withOriginalBlock(lost, plan, edge)
    expect(reverted.exits[3]).toEqual(exit)
    expect(differs(reverted, plan)).toBe(false)
    expect(planBlocks(plan, plan).some(blockChanged)).toBe(false)
  })

  it('lets a drag start past an hour without a jump', () => {
    expect(Timeline.resized(5400, 0, 1, 'exit')).toBe(5400)
    expect(Timeline.resized(5400, -60, 1, 'exit')).toBe(5340)
    expect(Timeline.resized(5400, 60, 1, 'exit')).toBe(5400)
    expect(Timeline.resized(3500, 900, 1, 'exit')).toBe(3600)
    expect(Timeline.nudged(5400, -1, 'exit')).toBe(5395)
    expect(Timeline.nudged(5400, 1, 'exit')).toBe(5400)
  })

  it('lays the block out with its marks', () => {
    const block = planBlocks(plan, plan)[6]
    expect(block.marks).toEqual([3000, 4200])
    expect(blockHelp(block)).toBe('Выход 4 · 50 мин – 1 ч 30 мин')
    expect(planBlocks(plan, plan)[0].marks).toEqual([])
  })
})

describe('the trainer’s text', () => {
  const durations = (line: string) =>
    highlightLine(classifyLines(`Тренировка\n${line}`)[1])
      .filter((run) => run.role === 'duration')
      .map((run) => run.text)

  it('highlights each time of a range whole, one-letter units too', () => {
    expect(durations('4 выход - 50мин - 1ч 10мин - 1ч 30мин + рюкзак')).toEqual(['50мин', '1ч 10мин', '1ч 30мин'])
    expect(durations('5 выход - 1 час 15 минут - 1 час 30 минут')).toEqual(['1 час 15 минут', '1 час 30 минут'])
    expect(durations('3 выход - 45-60 секунд')).toEqual(['45', '60 секунд'])
    expect(durations('4 выход - 25-30-45-60 минут + обувь')).toEqual(['25', '30', '45', '60 минут'])
    expect(durations('3 выход - 30 с')).toEqual(['30 с'])
    expect(durations('Exit 3 - 5 seconds')).toEqual(['5 seconds'])
    expect(durations('3 выход - 1 мин 30 сек ИЛИ до вставания')).toEqual(['1 мин 30 сек'])
  })
})
