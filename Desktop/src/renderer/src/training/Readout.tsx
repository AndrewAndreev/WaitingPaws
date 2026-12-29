import { Fragment, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { EarlyEntry, PlannedExit, TrainingPlan, type PlanRule } from '@core/models'
import { SessionPhase } from '@core/trainingSession'
import { call, ui, useApp } from '../store'
import { DoNotEnterIcon, EarlyEntryIcon, ExitNoteIcon, FalseStartIcon, FinishIcon, TriggerIcon } from '../ui/icons'
import { ExitMarksLine } from '../ui/ExitMarksLine'
import { TrainerTextView } from '../plan/TrainerTextView'
import type { LiveSession } from './live'
import { TrainerTextFold, useTrainerTextOpen } from './TrainerTextFold'

/// Right panel during a session, as little as reads at a glance (the Mac's `ConsoleReadout`). In the card: the exit
/// strip, «Выход 3» or «Перерыв», the exit's conditions in one quiet line only to read (in a break the next exit's ⚡
/// triggers instead), the big number over a thin line — «+0:05» in orange past the plan. Under the card the two steps,
/// then the trainer's text, open unless it is folded. The numbers of the whole training live in the timeline's header,
/// «Завершить» in the title bar.
export function Readout({ live }: { live: LiveSession }) {
  const status = live.status
  const shown = shownExit(live)
  const marks = status.marks && live.currentExit ? { times: status.marks, duration: live.currentExit.duration } : null
  const roomy = TrainingPlan.hasExitMarks(live.plan)
  return (
    <div className="readout">
      <div className={`readout__card tint-${status.tint}`}>
        <ExitStrip live={live} />
        <div className="readout__title">
          <span className="ellipsis">{live.readoutTitle}</span>
          {live.isBreak && <UndoFalseStart now={live.now} />}
        </div>
        <InfoLine plan={live.plan} exit={shown?.exit ?? null} outside={live.isAway || live.isLeaving} />
        <div className="readout__timer">
          <div className={`readout__digits tabular readout__digits--${status.tone}`}>{status.value}</div>
          {marks ? (
            <ExitMarksLine className="readout__marks" marks={marks.times} duration={marks.duration} elapsed={status.elapsed} />
          ) : (
            // Its room kept where nothing is counted down, so the card keeps its height.
            <div className={'readout__line' + (status.progress === null ? ' readout__line--none' : '') + (roomy ? ' readout__line--roomy' : '')}>
              <div className="readout__line-bar" style={{ width: `${Math.min(100, Math.max(0, (status.progress ?? 0) * 100))}%` }} />
            </div>
          )}
        </div>
      </div>
      <Transport live={live} />
      <SessionText live={live} exitIndex={shown?.index ?? null} />
    </div>
  )
}

/// The exit the card is about: the one under way (or about to start), in a break the next one.
function shownExit(live: LiveSession): { exit: PlannedExit; index: number } | null {
  const phase = live.phase
  const index = phase.kind === 'breakTime' ? phase.nextExitIndex : phase.kind === 'finished' ? null : phase.exitIndex
  const exit = index === null ? undefined : live.plan.exits[index]
  return exit && index !== null ? { exit, index } : null
}

/// Right after «Фальстарт», for as long as an undo still puts the owner back outside, «Отменить» beside «Перерыв»;
/// later, through the whole break, Ctrl+Z.
const BACK_OUTSIDE_FOR = 10_000
function UndoFalseStart({ now }: { now: number }) {
  const undo = useApp().falseStartUndo
  if (!undo || now - undo.pressedAt >= BACK_OUTSIDE_FOR) return null
  return (
    <button className="readout__undo" onClick={() => void call('session.undoFalseStart')} title={t('Undo the false start of exit %lld', undo.exitNumber) + ' (Ctrl+Z)'}>
      {t('Cancel|verb')}
    </button>
  )
}

// MARK: - The line about the exit

type InfoItem =
  | { kind: 'condition'; words: string; time: string }
  | { kind: 'rule'; words: string; time: string | null }
  | { kind: 'trigger'; words: string }
  | { kind: 'note'; words: string }

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)

/// «встала и пошла 0:30»: the trainer's words, lower-cased, and the time; «сразу» without one.
function condition(entry: EarlyEntry): InfoItem {
  const time = entry.delay !== null && entry.delay > 0 ? DurationText.clock(entry.delay) : EarlyEntry.unreadDelay(entry) ?? t('right away')
  return { kind: 'condition', words: lowerFirst(entry.event), time }
}

/// «⊖ тишина 0:30»; «⊖ ждать тишины» when the rule names no time.
function quietRule(rule: PlanRule): InfoItem {
  return rule.quietTime === null ? { kind: 'rule', words: t('wait for quiet'), time: null } : { kind: 'rule', words: t('quiet'), time: DurationText.clock(rule.quietTime) }
}

/// Outside the exit: its conditions and the rule against coming in; before it: what to take. Its note in both.
export function infoItems(plan: TrainingPlan, exit: PlannedExit, outside: boolean): InfoItem[] {
  const items: InfoItem[] = []
  if (outside) {
    items.push(...TrainingPlan.earlyEntries(plan, exit).map(condition))
    const rule = TrainingPlan.doNotEnterRule(plan)
    if (rule) items.push(quietRule(rule))
  } else {
    items.push(...exit.triggers.map((words): InfoItem => ({ kind: 'trigger', words })))
  }
  const note = PlannedExit.noteText(exit)
  if (note) items.push({ kind: 'note', words: note })
  return items
}

/// One quiet line about the exit, only to read. As tall as the plan's tallest such line: the card keeps one height
/// from phase to phase (the unseen variants share its grid cell).
function InfoLine({ plan, exit, outside }: { plan: TrainingPlan; exit: PlannedExit | null; outside: boolean }) {
  const variants = useMemo(() => {
    const seen = new Map<string, InfoItem[]>()
    for (const planned of plan.exits) {
      for (const out of [true, false]) {
        const items = infoItems(plan, planned, out)
        if (items.length) seen.set(JSON.stringify(items), items)
      }
    }
    return [...seen.values()]
  }, [plan])
  if (!variants.length) return null
  return (
    <div className="info-line">
      {variants.map((items, index) => (
        <InfoItems key={index} items={items} hidden />
      ))}
      <InfoItems items={exit ? infoItems(plan, exit, outside) : []} />
    </div>
  )
}

function InfoItems({ items, hidden = false }: { items: InfoItem[]; hidden?: boolean }) {
  return (
    <div className={'info-line__items' + (hidden ? ' is-sizer' : '')} aria-hidden={hidden || undefined}>
      {items.map((item, index) => {
        const timed = item.kind === 'condition' || item.kind === 'rule'
        const before = items[index - 1]
        const dot = timed && before && (before.kind === 'condition' || before.kind === 'rule')
        return (
          <span key={index} className={`info-item info-item--${item.kind}`}>
            {dot && <span className="info-item__dot">·</span>}
            {item.kind === 'rule' && <DoNotEnterIcon />}
            {item.kind === 'trigger' && <TriggerIcon />}
            {item.kind === 'note' && <ExitNoteIcon />}
            <span>{item.words}</span>
            {timed && item.time && <b className="tabular">{item.time}</b>}
          </span>
        )
      })}
    </div>
  )
}

// MARK: - The trainer's text

/// «Текст тренера ⌃» over the trainer's text: the exit of the moment (its line and the lines under it) one marked block
/// kept in view, the exits done faded.
function SessionText({ live, exitIndex }: { live: LiveSession; exitIndex: number | null }) {
  const [open, setOpen] = useTrainerTextOpen()
  const plan = live.plan
  const done = exitIndex ?? (live.isFinished ? plan.exits.length : 0)
  const current = exitIndex === null ? null : plan.exits[exitIndex]?.id ?? null
  const lit = useMemo(() => new Set(current ? [current] : []), [current])
  const dimmed = useMemo(() => new Set(plan.exits.slice(0, done).map((exit) => exit.id)), [plan.exits, done])
  if (!plan.rawText.trim()) return null
  return (
    <section className={'trainer-panel' + (open ? '' : ' trainer-panel--folded')}>
      <TrainerTextFold open={open} onChange={setOpen} />
      {open && <TrainerTextView className="trainer-panel__text" plan={plan} lit={lit} dimmed={dimmed} colorsOnlyLit focusExit={current} />}
    </section>
  )
}

// MARK: - The strip

/// One chip per exit: done ones dimmed, the current one highlighted, breaks as thin gaps (the iPhone's strip). A badge
/// on a chip's corner: ⚡ the exit has triggers, 🏃 it may end before its plan (`TrainingPlan.canEndEarly`). On the
/// corner, not after the time: the strip stays as wide as the plan.
function ExitStrip({ live }: { live: LiveSession }) {
  const ref = useRef<HTMLDivElement>(null)
  const current = live.currentExitIndex
  const phase = live.phase
  const breakAfter = phase.kind === 'breakTime' ? phase.afterExitIndex : null
  useLayoutEffect(() => {
    const strip = ref.current
    const chip = strip?.querySelector<HTMLElement>('.exit-chip--current')
    if (!strip || !chip) return
    strip.scrollTo({ left: chip.offsetLeft - strip.clientWidth / 2 + chip.offsetWidth / 2, behavior: 'smooth' })
  }, [current])
  const exits = live.plan.exits
  return (
    <div className="exit-strip" ref={ref}>
      {exits.map((exit, index) => {
        const state = current === null || index < current ? 'done' : index === current ? 'current' : 'upcoming'
        const pause = TrainingPlan.breakAfter(live.plan, index)
        const triggers = exit.triggers.length > 0
        const early = TrainingPlan.canEndEarly(live.plan, exit)
        const label = [
          t('Exit %lld', exit.number),
          exit.isOpen ? t('no set time') : PlannedExit.timeText(exit),
          ...(triggers ? [t('triggers')] : []),
          ...(early ? [t('may come back early')] : []),
        ].join(', ')
        return (
          <Fragment key={exit.id}>
            <span className={`exit-chip exit-chip--${state} tabular`} aria-label={label}>
              {exit.isOpen ? t('extra') : PlannedExit.compactTimeText(exit)}
              {(triggers || early) && (
                <span className="exit-chip__badges" aria-hidden>
                  {triggers && (
                    <span className="exit-chip__badge exit-chip__badge--trigger">
                      <TriggerIcon />
                    </span>
                  )}
                  {early && (
                    <span className="exit-chip__badge exit-chip__badge--early">
                      <EarlyEntryIcon />
                    </span>
                  )}
                </span>
              )}
            </span>
            {index < exits.length - 1 && (
              <span className={'exit-strip__gap' + (breakAfter === index ? ' exit-strip__gap--active' : '')} style={{ width: Math.max(6, Math.min(28, pause / 20)) }} />
            )}
          </Fragment>
        )
      })}
    </div>
  )
}

// MARK: - The two steps

/// The next step (Space) and the false start (Backspace): blue toward a break, pink toward an exit. Before the first
/// exit «Вышли» alone. Outside, «Фальстарт» runs out with the trainer's window («в первые 20 секунд…», else 20
/// seconds), its line shrinking, and folds away, leaving the row to «Вернулись»; in the last break «Завершить» leads
/// (asked first, as everywhere the training ends) and «Ещё выход» after it starts an extra exit without a planned time.
/// The keys are in the pointer's tips.
function Transport({ live }: { live: LiveSession }) {
  const phase = live.phase
  const lastBreak = phase.kind === 'breakTime' && phase.nextExitIndex === null
  const left = live.falseStartLeft
  const exit = live.currentExit
  const hint = !exit ? null : live.isBreak ? t('The break starts over, exit %lld after it', exit.number) : t('Exit %lld will be repeated after a break', exit.number)
  return (
    <div className="transport">
      {phase.kind === 'away' ? (
        <Step icon={<DoorStepIcon entering />} title={t('Back Inside')} keys={t('Space')} tone="rest" onClick={() => void call('session.command', 'endExit')} />
      ) : SessionPhase.canGoOutside(phase) ? (
        <Step icon={<DoorStepIcon />} title={t('Outside|step')} keys={t('Space')} tone="primary" onClick={() => void call('session.command', 'markBehindDoor')} />
      ) : phase.kind === 'breakTime' ? (
        <Step icon={<FinishIcon />} title={t('Finish')} keys={t('Space')} tone="primary" onClick={() => ui.set({ confirmFinish: true })} />
      ) : null}
      {lastBreak ? (
        <Step key="more" icon={<DoorStepIcon />} title={t('Another Exit')} tone="secondary" onClick={() => void call('session.command', 'startOpenExit')} />
      ) : (
        SessionPhase.canFalseStart(phase) &&
        !live.isReady && (
          <Step
            key="falseStart"
            icon={<FalseStartIcon />}
            title={t('False Start')}
            keys="Backspace"
            hint={hint}
            tone="warn"
            gone={left === 0}
            window={left !== null && left > 0 ? left / live.falseStartWindow : null}
            onClick={() => void call('session.command', 'resetExit')}
          />
        )
      )}
    </div>
  )
}

/// `window`: how much of the false start's time is left, a line along the button's bottom; `gone`: folded away.
function Step({
  icon,
  title,
  keys,
  hint = null,
  tone,
  gone = false,
  window = null,
  onClick,
}: {
  icon: ReactNode
  title: string
  keys?: string
  hint?: string | null
  tone: 'primary' | 'rest' | 'warn' | 'secondary'
  gone?: boolean
  window?: number | null
  onClick: () => void
}) {
  return (
    <button
      className={`step step--${tone}` + (gone ? ' step--gone' : '')}
      onClick={onClick}
      title={[keys ? `${title} (${keys})` : title, hint].filter(Boolean).join(' — ')}
      disabled={gone}
      tabIndex={gone ? -1 : undefined}
      aria-hidden={gone || undefined}
    >
      {icon}
      <span className="ellipsis">{title}</span>
      {window !== null && <span className="step__window" style={{ transform: `scaleX(${Math.min(1, window)})` }} />}
    </button>
  )
}

/// «Вышли» / «Вернулись»: a door open on its right side with an arrow out of it or back into it — the same drawing as
/// the Mac's and the iPhone's `DoorArrowShape` (a 24 px grid).
export function DoorStepIcon({ entering = false }: { entering?: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M14 9V5.5Q14 3 11.5 3H6.5Q4 3 4 5.5V18.5Q4 21 6.5 21H11.5Q14 21 14 18.5V15" />
      <path d={entering ? 'M21 12H9M13 8L9 12L13 16' : 'M9 12H21M17 8L21 12L17 16'} />
    </svg>
  )
}
