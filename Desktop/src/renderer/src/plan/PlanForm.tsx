import { useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import type { TrainingPlan } from '@core/models'
import { PlanParser } from '@core/planParser'
import { BreakFilledIcon, CalendarIcon, CheckIcon, ChevronDownIcon, DoNotEnterIcon, RuleIcon } from '../ui/icons'
import { MenuItem, MenuLabel, MenuSeparator, Tooltip } from '../ui/kit'
import { DurationMenu } from './DurationEditor'
import { PlanFormat, dateFromInput, dateInputValue, makeBreaksCommon, ownBreaks, restorableBreaks, restoreOwnBreaks, setDefaultBreak } from './planEdit'
import { samePointer, type PlanPointer } from './trainerText'

type SetPlan = (next: TrainingPlan | ((current: TrainingPlan) => TrainingPlan)) => void

/// One row without labels — the field's prompt, the calendar and ⏸ say what each is: the trainers, the date, the common
/// break, then the trainer's rules for the whole training as chips. The own breaks are blue in the table.
export function PlanForm({
  plan,
  setPlan,
  pointer,
  onPoint,
}: {
  plan: TrainingPlan
  setPlan: SetPlan
  pointer: PlanPointer | null
  onPoint: (target: PlanPointer, inside: boolean) => void
}) {
  return (
    <div className="plan-form">
      <input
        className="input plan-form__trainers"
        value={plan.trainers}
        placeholder={t('Trainers')}
        aria-label={t('Trainers')}
        spellCheck={false}
        onChange={(event) => setPlan((current) => ({ ...current, trainers: event.target.value }))}
      />
      <DateField value={plan.date} onChange={(date) => setPlan((current) => ({ ...current, date }))} />
      <span onPointerEnter={() => onPoint({ kind: 'commonBreak' }, true)} onPointerLeave={() => onPoint({ kind: 'commonBreak' }, false)}>
        <CommonBreakMenu plan={plan} setPlan={setPlan} lit={pointer?.kind === 'commonBreak'} />
      </span>
      {ruleChips(plan).map((chip) => (
        <Tooltip key={chip.help} content={<span className="plan-tip">{chip.help}</span>}>
          <span
            className={`plan-rule plan-rule--${chip.tone}` + (chip.pointer && samePointer(chip.pointer, pointer) ? ' is-lit' : '')}
            tabIndex={0}
            onPointerEnter={() => chip.pointer && onPoint(chip.pointer, true)}
            onPointerLeave={() => chip.pointer && onPoint(chip.pointer, false)}
          >
            {chip.icon}
            <span className="ellipsis">{chip.title}</span>
          </span>
        </Tooltip>
      ))}
    </div>
  )
}

interface RuleChip {
  title: string
  tone: 'quiet' | 'rule'
  icon: ReactNode
  /// The trainer's words.
  help: string
  pointer: PlanPointer | null
}

/// «⛔ Ждать тишины 30 с» (the trainer's 🚩, what it asks) and «🔖 фальстарт»: the trainer's rules for the whole training.
/// Its other notes («Все перерывы 2 минуты», «В перерывах сидите за столом») are in the trainer's text, the break in
/// «⏸ 2 мин»: no chip that only counts them.
function ruleChips(plan: TrainingPlan): RuleChip[] {
  return plan.notes.flatMap((note): RuleChip[] => {
    const help = PlanParser.stripDecorations(note)
    if (PlanParser.isDoNotEnterRule(note)) {
      return [{ title: PlanFormat.quietRuleTitle(note), tone: 'quiet', icon: <DoNotEnterIcon />, help, pointer: { kind: 'quietRule' } }]
    }
    if (PlanParser.isFalseStartRule(help.toLowerCase())) return [{ title: t('false start'), tone: 'rule', icon: <RuleIcon />, help, pointer: null }]
    return []
  })
}

/// Break between exits: presets, the current value if it is not one of them, «Другой…», and under the own breaks it
/// would take away, «Сделать все по 2 мин» (then «Вернуть: …»).
function CommonBreakMenu({ plan, setPlan, lit }: { plan: TrainingPlan; setPlan: SetPlan; lit: boolean }) {
  /// The own breaks «Сделать все по 2 мин» took away.
  const [taken, setTaken] = useState<ReadonlyMap<string, number>>(new Map())
  const value = plan.defaultBreak
  const own = ownBreaks(plan).map((exit) => ({ number: exit.number, value: exit.breakAfter ?? 0 }))
  const restorable = restorableBreaks(plan, taken)
  const presets = PlanFormat.breakPresets.includes(value) ? PlanFormat.breakPresets : [...PlanFormat.breakPresets, value].sort((a, b) => a - b)
  const set = (next: number) => setPlan((current) => setDefaultBreak(current, next))
  return (
    <DurationMenu
      tooltip={t('Break between exits — for every exit except those with their own break')}
      items={presets.map((preset) => (
        <MenuItem key={preset} icon={preset === value ? <CheckIcon /> : null} onSelect={() => set(preset)}>
          {DurationText.short(preset)}
        </MenuItem>
      ))}
      more={
        own.length > 0 ? (
          <>
            <MenuSeparator />
            <MenuLabel>
              <span className="plan-menu-label">{own.length === 1 ? t('Custom breaks: %@|one', PlanFormat.breaksList(own)) : t('Custom breaks: %@', PlanFormat.breaksList(own))}</span>
            </MenuLabel>
            <MenuItem
              onSelect={() => {
                const common = makeBreaksCommon(plan)
                setTaken(common.taken)
                setPlan(common.plan)
              }}
            >
              {t('Set All to %@', DurationText.short(value))}
            </MenuItem>
          </>
        ) : restorable.length > 0 ? (
          <>
            <MenuSeparator />
            <MenuItem
              onSelect={() => {
                setPlan((current) => restoreOwnBreaks(current, taken))
                setTaken(new Map())
              }}
            >
              {t('Restore: %@', PlanFormat.breaksList(restorable))}
            </MenuItem>
          </>
        ) : null
      }
      editor={{
        value,
        onChange: (next) => {
          if (next !== null) set(next)
        },
        title: t('Break Between Exits'),
        presets: PlanFormat.breakPresets,
        tint: 'break',
      }}
    >
      <button type="button" className={'btn plan-form__break tabular' + (lit ? ' is-lit' : '')} aria-label={`${t('Break Between Exits')}: ${DurationText.short(value)}`}>
        <BreakFilledIcon />
        {DurationText.short(value)}
        <ChevronDownIcon />
      </button>
    </DurationMenu>
  )
}

/// The schedule's date as the history writes it — «Вс, 4 окт.», the year only when it is not this one; a click opens the
/// calendar.
function DateField({ value, onChange }: { value: number | null; onChange: (date: number) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="plan-form__date">
      <input
        ref={input}
        type="date"
        className="plan-form__date-input"
        tabIndex={-1}
        aria-hidden
        value={dateInputValue(value)}
        onChange={(event) => {
          const date = dateFromInput(event.target.value)
          if (date !== null) onChange(date)
        }}
      />
      <button
        type="button"
        className="btn tabular"
        aria-label={`${t('Date')}: ${PlanFormat.day(value ?? Date.now())}`}
        onClick={() => {
          try {
            input.current?.showPicker()
          } catch {
            input.current?.focus()
          }
        }}
      >
        <CalendarIcon />
        {PlanFormat.day(value ?? Date.now())}
      </button>
    </div>
  )
}
