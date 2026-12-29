// The schedule review dialog's pure logic: the trainer's text line by line, its coloured and struck-through words, the
// exit ↔ line link, the plan wording and the table edits (port of MacPlanSupport / MacPlanReviewSheet behaviour).
import { beforeEach, describe, expect, it } from 'vitest'
import { PlanParser, PlannedExit, TrainingPlan, setCoreLanguage } from '@core/index'
import { setLanguage } from '@shared/i18n'
import {
  PlanFormat,
  addExit,
  canDelete,
  canShift,
  dateFromInput,
  dateInputValue,
  deleteExits,
  duplicateExits,
  moveExits,
  makeBreaksCommon,
  moveOffsets,
  ownBreaks,
  quietTime,
  restorableBreaks,
  restoreOwnBreaks,
  setBreakAfter,
  setDefaultBreak,
  shiftExits,
  stepDuration,
  updateExit,
  withMinutes,
  withSeconds,
} from '../src/renderer/src/plan/planEdit'
import { exitOfLine, linePointer, linesOfExits, linesOfPointer, lineWords, planTextLink, trainerBreak, trainerExit, trainerLines, type PlanTextLink, type WordRole } from '../src/renderer/src/plan/trainerText'
import { DraftSync } from '../src/renderer/src/plan/draftSync'

const demo = `🐹 Тренировка на воскресенье - Аня/Марк - 04.10.2026

➡️ Второго человека уводим из квартиры минимум за 30-40 минут до начала тренировки
➡️ За 30-60 минут включить музыку, отпереть дверь изнутри, закрыть окна
➡️ В перерывах сидите за столом, работаете
➡️ Все перерывы 2 минуты

1 выход - 10 секунд
2 выход - 30 секунд
3 выход - 15 секунд
4 выход - 1 минута
5 выход - 45 секунд
6 выход - 2 минуты ИЛИ до вставания
Перерыв 5 минут
7 выход - 30 секунд
8 выход - 3 минуты ИЛИ до вставания
9 выход - 1 минута

🔖 Фальстарт: если пошла к двери во время длинного выхода - сразу возвращаемся

`

function plan(durations: number[], extra: Partial<TrainingPlan> = {}): TrainingPlan {
  return TrainingPlan.make({ exits: durations.map((duration, index) => PlannedExit.make({ number: index + 1, duration })), ...extra })
}

beforeEach(() => {
  setCoreLanguage('ru')
  setLanguage('ru')
})

/// The words of a role on the line that contains `part`.
function words(link: PlanTextLink, part: string, role: WordRole): string[] {
  return lineWords(link, lineWith(link, part)).filter((run) => run.role === role).map((run) => run.text)
}
function lineWith(link: PlanTextLink, part: string) {
  const line = link.lines.find((item) => item.text.includes(part))
  if (!line) throw new Error(`no line with «${part}»`)
  return line
}
const stale = (link: PlanTextLink, part: string) => lineWords(link, lineWith(link, part)).filter((run) => run.stale).map((run) => run.text)
const texts = (link: PlanTextLink, ids: Set<number>) => link.lines.filter((line) => ids.has(line.id)).map((line) => line.text)

const conditions = `Тренировка - Таня - 25.12.2026
1 выход - 5 секунд
2 выход - 4 минуты + обувь + ключ ИЛИ до вставания
🟡 Если встала и пошла - входим через 1 минуту
Перерыв 5 минут
3 выход - 2 минуты

➡️ Все перерывы 2 минуты
🟢 Если легла - входим через 20 секунд
🚩 Если залаяла - ни в коем случае не входить, входим когда молчала 30 секунд
🔖 Фальстарт: если пошла к двери - сразу возвращаемся
Делаем вечером`

describe('the trainer’s text', () => {
  it('knows what every line set in the plan', () => {
    const lines = trainerLines(demo)
    expect(lines).toHaveLength(19)
    expect(lines.map((line) => line.target.kind)).toEqual([
      'header', 'none', 'none', 'none', 'none', 'commonBreak', 'none',
      'exit', 'exit', 'exit', 'exit', 'exit', 'exit', 'underExit', 'exit', 'exit', 'exit', 'none', 'falseStartRule',
    ])
    expect(lines[7]).toMatchObject({ target: { kind: 'exit', ordinal: 0 }, writtenNumber: 1 })
    expect(lines[13].target).toEqual({ kind: 'underExit', ordinal: 5 })
    expect(lines[16]).toMatchObject({ target: { kind: 'exit', ordinal: 8 }, writtenNumber: 9 })
    expect(trainerLines(conditions).map((line) => line.target.kind)).toEqual([
      'header', 'exit', 'exit', 'underExit', 'underExit', 'exit', 'none', 'commonBreak', 'commonCondition', 'quietRule', 'falseStartRule', 'none',
    ])
  })

  it('counts a Windows line break (CRLF) as one', () => {
    const lines = trainerLines(demo.replace(/\n/g, '\r\n'))
    expect(lines).toHaveLength(19)
    expect(lines[13].target).toEqual({ kind: 'underExit', ordinal: 5 })
  })

  it('colours what the plan read from the words', () => {
    const link = planTextLink(PlanParser.parse(conditions))
    expect(lineWords(link, link.lines[2]).map((run) => run.text).join('')).toBe('2 выход - 4 минуты + обувь + ключ ИЛИ до вставания')
    expect(words(link, '2 выход', 'strong')).toEqual(['2 выход'])
    expect(words(link, '2 выход', 'exitTime')).toEqual(['4 минуты'])
    expect(words(link, '2 выход', 'trigger')).toEqual(['обувь', 'ключ'])
    // Its own line about standing up says what standing up means there: «ИЛИ до вставания» is no condition of its own.
    expect(words(link, '2 выход', 'info')).toEqual([])
    expect(words(link, 'встала и пошла', 'plain')).toEqual(['встала и пошла'])
    expect(words(link, 'встала и пошла', 'infoTime')).toEqual(['1 минуту'])
    expect(words(link, 'Перерыв', 'infoTime')).toEqual(['5 минут'])
    expect(words(link, 'Все перерывы', 'infoTime')).toEqual(['2 минуты'])
    expect(words(link, 'залаяла', 'danger')).toEqual(['30 секунд'])
    expect(words(link, 'Фальстарт', 'rule')).toEqual(['🔖 Фальстарт:'])
    expect(words(link, 'Делаем', 'faint')).toEqual(['Делаем вечером'])
    expect(words(link, 'Тренировка', 'title')).toEqual(['Тренировка'])
    expect(words(link, 'Тренировка', 'strong')).toEqual(['Таня', '25.12.2026'])
    expect(link.lines.flatMap((line) => lineWords(link, line)).some((run) => run.stale)).toBe(false)

    const standing = planTextLink(PlanParser.parse(demo))
    expect(words(standing, '6 выход', 'info')).toEqual(['ИЛИ до вставания'])
    const english = planTextLink(PlanParser.parse('Training\nExit 6 - 2 minutes OR until the dog stands up'))
    expect(words(english, 'Exit 6', 'strong')).toEqual(['Exit 6'])
    expect(words(english, 'Exit 6', 'exitTime')).toEqual(['2 minutes'])
    expect(words(english, 'Exit 6', 'info')).toEqual(['OR until the dog stands up'])
  })

  it('leaves the wait for quiet without its colours away from the exit under way', () => {
    const link = planTextLink(PlanParser.parse(conditions))
    expect(lineWords(link, lineWith(link, 'залаяла'), true).every((run) => run.role === 'quiet')).toBe(true)
  })

  it('strikes through the words the owner has changed since', () => {
    const parsed = PlanParser.parse(conditions)
    const [first, second] = parsed.exits
    let edited = updateExit(parsed, second.id, { duration: 180, triggers: ['ключ'], earlyEntries: [{ ...second.earlyEntries[0], delay: 90 }] })
    edited = setBreakAfter({ ...edited, defaultBreak: 180, trainers: 'Аня', commonEarlyEntries: [] }, second.id, 240)
    const link = planTextLink(edited)
    expect(stale(link, 'Тренировка')).toEqual(['Таня'])
    expect(stale(link, '1 выход')).toEqual([])
    expect(stale(link, '2 выход')).toEqual(['4 минуты', 'обувь'])
    expect(stale(link, 'встала и пошла')).toEqual(['1 минуту'])
    expect(stale(link, 'Перерыв')).toEqual(['5 минут'])
    expect(stale(link, 'Все перерывы')).toEqual(['2 минуты'])
    expect(stale(link, 'легла')).toEqual(['легла', '20 секунд'])
    // What the table shows in white, and quotes in its tips.
    expect(trainerExit(link, edited.exits[1])?.duration).toBe(240)
    expect(trainerBreak(link, edited.exits[1])).toBe(300)
    expect(trainerBreak(link, first)).toBe(120)
    expect(trainerBreak(link, edited.exits[2])).toBeNull()

    // An exit taken out: its lines whole.
    const removed = planTextLink(deleteExits(parsed, [second.id])!.plan)
    expect(exitOfLine(removed, lineWith(removed, '2 выход'))).toBeNull()
    expect(stale(removed, '2 выход').join('')).toBe('2 выход - 4 минуты + обувь + ключ ИЛИ до вставания')
    expect(stale(removed, 'Перерыв').join('')).toBe('Перерыв 5 минут')
    expect(stale(removed, '1 выход')).toEqual([])
  })

  it('links exits to their lines and keeps the link after edits', () => {
    const parsed = PlanParser.parse(demo)
    const link = planTextLink(parsed)
    expect(parsed.exits.map((exit) => texts(link, linesOfExits(link, [exit.id]))[0].split(' ')[0])).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9'])
    // The own break is under its exit.
    expect(texts(link, linesOfExits(link, [parsed.exits[5].id]))).toEqual(['6 выход - 2 минуты ИЛИ до вставания', 'Перерыв 5 минут'])

    // The last moved to the top, one added by hand, one duplicated: the lines follow their exits, the owner's have none.
    const moved = moveExits(parsed, [parsed.exits[8].id], 0)
    const added = addExit(moved, []).plan
    const edited = duplicateExits(added, [added.exits[1].id])!.plan
    const again = planTextLink(JSON.parse(JSON.stringify(edited)) as TrainingPlan)
    expect(edited.exits.map((exit) => again.ordinals.get(exit.id) ?? null)).toEqual([8, 0, null, 1, 2, 3, 4, 5, 6, 7, null])
    expect(exitOfLine(again, lineWith(again, '9 выход'))?.number).toBe(1)
  })

  it('points both ways: from a line to the plan, from the plan to its lines', () => {
    const parsed = PlanParser.parse(conditions)
    const link = planTextLink(parsed)
    const [first, second] = parsed.exits
    expect(linePointer(link, lineWith(link, '2 выход'))).toEqual({ kind: 'exit', id: second.id })
    expect(linePointer(link, lineWith(link, 'встала и пошла'))).toEqual({ kind: 'exit', id: second.id })
    expect(linePointer(link, lineWith(link, 'Перерыв'))).toEqual({ kind: 'breakAfter', id: second.id })
    expect(linePointer(link, lineWith(link, 'Все перерывы'))).toEqual({ kind: 'commonBreak' })
    expect(linePointer(link, lineWith(link, 'легла'))).toEqual({ kind: 'commonConditions' })
    expect(linePointer(link, lineWith(link, 'залаяла'))).toEqual({ kind: 'quietRule' })
    expect([lineWith(link, 'Тренировка'), lineWith(link, 'Фальстарт'), lineWith(link, 'Делаем')].map((line) => linePointer(link, line))).toEqual([null, null, null])

    expect(texts(link, linesOfPointer(link, { kind: 'exit', id: second.id }))).toEqual([conditions.split('\n')[2], conditions.split('\n')[3]])
    expect(texts(link, linesOfPointer(link, { kind: 'breakAfter', id: second.id }))).toEqual(['Перерыв 5 минут'])
    // No break of its own: the common one's line.
    expect(texts(link, linesOfPointer(link, { kind: 'breakAfter', id: first.id }))).toEqual(['➡️ Все перерывы 2 минуты'])
    expect(linesOfPointer(link, null).size).toBe(0)
  })

  it('matches a plan from before `sourceIndex` by order, or by the written number once it was edited', () => {
    const parsed = PlanParser.parse('Тренировка\n1 выход - 5 секунд\n2 выход - 10 секунд\n3 выход - 15 секунд')
    const old = { ...parsed, id: 'OLD', exits: parsed.exits.map((exit) => ({ ...exit, sourceIndex: null })) }
    expect(old.exits.map((exit) => planTextLink(old).ordinals.get(exit.id))).toEqual([0, 1, 2])
    const edited = { ...old, id: 'EDITED', exits: old.exits.slice(1) }
    expect(edited.exits.map((exit) => planTextLink(edited).ordinals.get(exit.id))).toEqual([1, 2])
  })
})

describe('plan wording', () => {
  it('writes a length in one form everywhere', () => {
    expect(PlanFormat.cell(90)).toBe('1 мин 30 с')
    expect(PlanFormat.cell(120)).toBe('2 мин')
    expect(PlanFormat.cell(45)).toBe('45 с')
    expect(PlanFormat.approx(1690)).toBe('≈ 28 мин')
    expect(PlanFormat.approx(130)).toBe('≈ 2 мин 10 с')
    expect(PlanFormat.signed(30)).toBe('+30 с')
    expect(PlanFormat.signed(-60)).toBe('−1 мин')
  })

  it('writes conditions, rules and breaks in the card’s words', () => {
    const parsed = PlanParser.parse(conditions)
    expect(parsed.exits[1].earlyEntries.map(PlanFormat.entryWords)).toEqual(['встала и пошла 1:00'])
    expect(PlanParser.parse(demo).exits[5].earlyEntries.map(PlanFormat.entryWords)).toEqual(['встала сразу'])
    const quiet = '🚩 Если залаяла - ни в коем случае не входить, входим когда молчала 30 секунд'
    expect(quietTime(quiet)).toBe(30)
    expect(PlanFormat.quietRuleTitle(quiet)).toBe('Ждать тишины 30 с')
    expect(PlanFormat.quietRuleTitle('🚩 Если залаяла - ни в коем случае не входить')).toBe('Ждать тишины')
    expect(PlanFormat.breaksList([{ number: 3, value: 300 }, { number: 5, value: 60 }])).toBe('после 3-го — 5 мин, после 5-го — 1 мин')
  })

  it('writes the date as the history does, the year only when it is another', () => {
    const now = new Date(2026, 11, 29).getTime()
    expect(PlanFormat.day(new Date(2026, 11, 25, 12).getTime(), now)).toBe('Пт, 25 дек.')
    expect(PlanFormat.day(new Date(2025, 11, 25, 12).getTime(), now)).toContain('2025')
  })
})

describe('table edits', () => {
  it('adds an exit after the selection with the duration of the exit above', () => {
    const base = plan([10, 30, 60])
    const edit = addExit(base, [base.exits[1].id])
    expect(edit.plan.exits.map((exit) => exit.duration)).toEqual([10, 30, 30, 60])
    expect(edit.plan.exits.map((exit) => exit.number)).toEqual([1, 2, 3, 4])
    expect(edit.selection).toEqual([edit.plan.exits[2].id])
    expect(addExit(base, []).plan.exits.map((exit) => exit.duration)).toEqual([10, 30, 60, 60])
    expect(addExit(plan([]), []).plan.exits.map((exit) => exit.duration)).toEqual([30])
  })

  it('duplicates the selection with new ids right after it', () => {
    const base = plan([10, 30, 60])
    const edit = duplicateExits(base, [base.exits[0].id, base.exits[1].id])!
    expect(edit.plan.exits.map((exit) => exit.duration)).toEqual([10, 30, 10, 30, 60])
    expect(new Set(edit.plan.exits.map((exit) => exit.id)).size).toBe(5)
    expect(edit.selection).toEqual([edit.plan.exits[2].id, edit.plan.exits[3].id])
    expect(edit.selection.every((id) => /^[0-9A-F-]{36}$/.test(id))).toBe(true)
    expect(duplicateExits(base, [])).toBeNull()
  })

  it('deletes but keeps at least one exit, selecting the next row', () => {
    const base = plan([10, 30, 60])
    const edit = deleteExits(base, [base.exits[1].id])!
    expect(edit.plan.exits.map((exit) => exit.duration)).toEqual([10, 60])
    expect(edit.plan.exits.map((exit) => exit.number)).toEqual([1, 2])
    expect(edit.selection).toEqual([base.exits[2].id])
    expect(deleteExits(base, [base.exits[2].id])!.selection).toEqual([base.exits[1].id])
    expect(deleteExits(base, base.exits.map((exit) => exit.id))).toBeNull()
    expect(canDelete(base, base.exits.map((exit) => exit.id))).toBe(false)
    expect(canDelete(base, ['unknown'])).toBe(false)
  })

  it('moves like Swift’s move(fromOffsets:toOffset:)', () => {
    expect(moveOffsets(['a', 'b', 'c', 'd'], [0], 2)).toEqual(['b', 'a', 'c', 'd'])
    expect(moveOffsets(['a', 'b', 'c', 'd'], [3], 0)).toEqual(['d', 'a', 'b', 'c'])
    expect(moveOffsets(['a', 'b', 'c', 'd'], [0, 1], 4)).toEqual(['c', 'd', 'a', 'b'])
    expect(moveOffsets(['a', 'b', 'c', 'd'], [1, 3], 1)).toEqual(['a', 'b', 'd', 'c'])
    const base = plan([10, 20, 30])
    expect(moveExits(base, [base.exits[0].id], 3).exits.map((exit) => [exit.number, exit.duration])).toEqual([
      [1, 20],
      [2, 30],
      [3, 10],
    ])
    expect(moveExits(base, [base.exits[0].id], 1)).toBe(base)
  })

  it('shifts the selection up and down', () => {
    const base = plan([10, 20, 30])
    expect(shiftExits(base, [base.exits[1].id], -1)!.exits.map((exit) => exit.duration)).toEqual([20, 10, 30])
    expect(shiftExits(base, [base.exits[1].id], 1)!.exits.map((exit) => exit.duration)).toEqual([10, 30, 20])
    expect(shiftExits(base, [base.exits[0].id, base.exits[1].id], 1)!.exits.map((exit) => exit.duration)).toEqual([30, 10, 20])
    expect(canShift(base, [base.exits[0].id], -1)).toBe(false)
    expect(canShift(base, [base.exits[2].id], 1)).toBe(false)
    expect(shiftExits(base, [base.exits[2].id], 1)).toBeNull()
  })

  it('keeps the exits done or running in their places during a training', () => {
    const base = plan([10, 20, 30, 40])
    const [first, second, third, fourth] = base.exits.map((exit) => exit.id)
    // Added or duplicated from a done exit: after all of them.
    expect(addExit(base, [first], 2).plan.exits.map((exit) => exit.duration)).toEqual([10, 20, 20, 30, 40])
    expect(duplicateExits(base, [first], 2)!.plan.exits.map((exit) => exit.duration)).toEqual([10, 20, 10, 30, 40])
    // Only the later ones go.
    expect(deleteExits(base, [first, third], 2)!.plan.exits.map((exit) => exit.duration)).toEqual([10, 20, 40])
    expect(deleteExits(base, [first, second], 2)).toBeNull()
    expect([canDelete(base, [second], 2), canDelete(base, [third], 2)]).toEqual([false, true])
    // Nothing moves out of their part or into it.
    expect([canShift(base, [second], 1, 2), canShift(base, [third], -1, 2), canShift(base, [fourth], -1, 2)]).toEqual([false, false, true])
    expect(moveExits(base, [second], 4, 2)).toBe(base)
    expect(moveExits(base, [fourth], 0, 2).exits.map((exit) => exit.duration)).toEqual([10, 20, 40, 30])
  })

  it('keeps own breaks only where they differ from the common break', () => {
    const base = plan([10, 20, 30, 40])
    const own = { ...base, exits: base.exits.map((exit, index) => (index === 0 ? { ...exit, breakAfter: 300 } : index === 1 ? { ...exit, breakAfter: 60 } : exit)) }
    expect(ownBreaks(own).map((exit) => exit.number)).toEqual([1, 2])
    const common = setDefaultBreak(own, 300)
    expect(common.defaultBreak).toBe(300)
    expect(common.exits.map((exit) => exit.breakAfter)).toEqual([null, 60, null, null])
    // «Сделать все по 2 мин» and «Вернуть»: not on an exit that has got another break since, nor one now common.
    const { plan: flat, taken } = makeBreaksCommon(own)
    expect(flat.exits.every((exit) => exit.breakAfter === null)).toBe(true)
    expect(restorableBreaks(flat, taken).map(({ number, value }) => [number, value])).toEqual([[1, 300], [2, 60]])
    expect(restoreOwnBreaks(flat, taken)).toEqual(own)
    expect(restoreOwnBreaks(setBreakAfter(flat, flat.exits[0].id, 90), taken).exits.map((exit) => exit.breakAfter)).toEqual([90, 60, null, null])
    expect(restorableBreaks(setDefaultBreak(flat, 60), taken).map((item) => item.number)).toEqual([1])
    expect(setBreakAfter(own, own.exits[1].id, 120).exits[1].breakAfter).toBeNull()
    expect(setBreakAfter(own, own.exits[2].id, 90).exits[2].breakAfter).toBe(90)
    // The last exit's break never plays: not an own break.
    const last = { ...base, exits: base.exits.map((exit, index) => (index === 3 ? { ...exit, breakAfter: 300 } : exit)) }
    expect(ownBreaks(last)).toEqual([])
  })

  it('converts the schedule date for the date picker (noon, local time)', () => {
    const noon = new Date(2026, 9, 4, 12).getTime()
    expect(dateInputValue(noon)).toBe('2026-10-04')
    expect(dateFromInput('2026-10-04')).toBe(noon)
    expect(dateFromInput('')).toBeNull()
  })

  it('steps durations like the Mac editor', () => {
    expect(stepDuration(55, 1)).toBe(60)
    expect(stepDuration(60, 1)).toBe(90)
    expect(stepDuration(90, -1)).toBe(60)
    expect(stepDuration(60, -1)).toBe(55)
    expect(stepDuration(3, -1)).toBe(0)
    expect(withMinutes(95, 3)).toBe(215)
    expect(withMinutes(95, 500)).toBe(120 * 60 + 35)
    expect(withSeconds(95, 10)).toBe(70)
    expect(withSeconds(95, 75)).toBe(119)
  })
})

describe('draft sync', () => {
  it('skips echoes and stale states, takes changes from elsewhere', () => {
    const sync = new DraftSync('P0')
    sync.send('A')
    sync.send('B')
    expect(sync.receive('P0')).toBe('keep') // pushed for another reason before our edits arrived
    expect(sync.receive('A')).toBe('keep')
    expect(sync.receive('P0')).toBe('replace') // the backend's value really changed back
    sync.send('C')
    sync.send('D')
    expect(sync.receive('D')).toBe('keep') // coalesced echo
    expect(sync.pending).toBe(0)
    expect(sync.receive('D')).toBe('keep')
    expect(sync.receive('E')).toBe('replace')
  })
})
