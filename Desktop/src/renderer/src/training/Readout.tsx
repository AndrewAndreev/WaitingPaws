import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { EarlyEntry, PlannedExit, TrainingPlan, type PlanRule } from '@core/models'
import { SessionPhase } from '@core/trainingSession'
import { call } from '../store'
import { ChevronDownIcon, DoNotEnterIcon, EarlyEntryIcon, ExitNoteIcon, FalseStartIcon, FinishIcon, StandIcon, TriggerIcon } from '../ui/icons'
import { Kbd } from '../ui/kit'
import { ExitMarksLine } from '../ui/ExitMarksLine'
import type { LiveSession } from './live'
import { TrainerText } from './TrainerText'

/// Right panel during a session (the Mac's «Пульт»): under the exit strip, what this exit (or break) is; then the
/// timer — big digits in the phase's colour over a progress line, the focus of the window — and the same two buttons
/// as on the iPhone, with their keys. Under the buttons, what goes with the exit: outside, when to come back early
/// and its note; in a break, what to prepare for the next one. Then the trainer's text with that exit marked. The
/// numbers of the whole training live in the timeline's header, «Завершить» in the title bar.
export function Readout({ live }: { live: LiveSession }) {
  const neutral = live.isReady || live.isLeaving
  const brief = exitBrief(live)
  // An exit of several times («50мин - 1ч 10мин - 1ч 30мин»): its line with a tick at each time, from the exit's
  // start on (filled once behind the door); the number counts up (`LiveSession.countsUp`).
  const exit = live.currentExit
  const marks = live.isReady || live.isLeaving || live.isAway ? live.currentMarks : null
  const stage = live.rangeStage
  return (
    <div className="readout">
      <div className={`readout__card tint-${live.tint}`}>
        <ExitStrip live={live} />
        <div className="readout__about">
          <div className="readout__title">
            <span>{live.title}</span>
            {live.session.attempt > 1 && !live.isBreak && <span className="readout__attempt">{t('attempt %lld', live.session.attempt)}</span>}
            {brief && <ExitCluster plan={live.plan} exit={brief.exit} />}
          </div>
          <Info live={live} />
        </div>
        <div className="readout__timer">
          <div className={'readout__digits tabular' + (neutral ? ' readout__digits--neutral' : '') + (stage ? ` readout__digits--${stage}` : '')}>{live.timerText}</div>
          {marks && exit ? (
            <ExitMarksLine className="readout__marks" marks={marks} duration={exit.duration} elapsed={live.isAway ? live.elapsed : null} />
          ) : (
            // An extra exit has no plan to fill up to: no line (its place stays, the card keeps its height). Under a plan
            // with an exit of several times, the room of that exit's times stays under every line too.
            <div className={'readout__line' + (live.isOpenExit ? ' readout__line--none' : '') + (TrainingPlan.hasExitMarks(live.plan) ? ' readout__line--roomy' : '')}>
              <div className="readout__line-bar" style={{ width: `${Math.min(100, Math.max(0, (live.isAway || live.isBreak ? live.progress : 0) * 100))}%` }} />
            </div>
          )}
          <div className={'readout__caption' + (live.overdue ? ' readout__caption--over' : '')}>{live.timerCaption}</div>
        </div>
      </div>
      <Transport live={live} />
      {brief?.mode === 'outside' && <OutsideBrief key={brief.exit.id} plan={live.plan} exit={brief.exit} />}
      {brief?.mode === 'prepare' && <PrepareBrief plan={live.plan} exit={brief.exit} />}
      <TrainerText plan={live.plan} exitIndex={brief?.index ?? (live.isFinished ? live.plan.exits.length : null)} />
    </div>
  )
}

/// The exit the panel is about: the current one outside, the next one in a break (and the first before it starts).
function exitBrief(live: LiveSession): { exit: PlannedExit; index: number; mode: 'outside' | 'prepare' } | null {
  const phase = live.phase
  switch (phase.kind) {
    case 'leaving':
    case 'away':
      return live.plan.exits[phase.exitIndex] ? { exit: live.plan.exits[phase.exitIndex], index: phase.exitIndex, mode: 'outside' } : null
    case 'ready':
      return live.plan.exits[phase.exitIndex] ? { exit: live.plan.exits[phase.exitIndex], index: phase.exitIndex, mode: 'prepare' } : null
    case 'breakTime':
      return phase.nextExitIndex !== null && live.plan.exits[phase.nextExitIndex]
        ? { exit: live.plan.exits[phase.nextExitIndex], index: phase.nextExitIndex, mode: 'prepare' }
        : null
    case 'finished':
      return null
  }
}

/// ⚡2 🏃2 📝 next to «Выход 8»: what goes with the exit, at a glance. An exit with none of it shows nothing.
function ExitCluster({ plan, exit }: { plan: TrainingPlan; exit: PlannedExit }) {
  const triggers = exit.triggers.length
  const entries = TrainingPlan.earlyEntries(plan, exit).length
  const note = PlannedExit.noteText(exit) !== null
  if (!triggers && !entries && !note) return null
  return (
    <span className="readout__cluster" aria-label={t('Triggers: %lld, conditions for coming back early: %lld', triggers, entries)}>
      <span className={'cluster-badge' + (triggers ? '' : ' is-empty')}>
        <TriggerIcon />
        {triggers > 0 && triggers}
      </span>
      <span className={'cluster-badge' + (entries ? '' : ' is-empty')}>
        <EarlyEntryIcon />
        {entries > 0 && entries}
      </span>
      <span className={'cluster-badge' + (note ? '' : ' is-empty')}>
        <ExitNoteIcon />
      </span>
    </span>
  )
}

/// Outside: «Ранний вход» — a plate per condition (the trainer's colour, what the dog does, «через 2:00» large), the
/// «⛔ ждать тишины» rule in red, then the exit's note folded to one line.
function OutsideBrief({ plan, exit }: { plan: TrainingPlan; exit: PlannedExit }) {
  const entries = TrainingPlan.earlyEntries(plan, exit)
  const stop = TrainingPlan.doNotEnterRule(plan)
  const note = PlannedExit.noteText(exit)
  return (
    <>
      {entries.length > 0 && (
        <section className="brief">
          <h4 className="brief__title">
            <EarlyEntryIcon />
            {t('Coming back early')}
          </h4>
          {entries.map((entry) => (
            <EntryPlate key={entry.id} entry={entry} />
          ))}
          {stop && <StopPlate rule={stop} />}
        </section>
      )}
      {note && <NotePlate note={note} />}
    </>
  )
}

function EntryPlate({ entry }: { entry: EarlyEntry }) {
  const soon = entry.delay !== null && entry.delay > 0
  const unread = soon ? null : EarlyEntry.unreadDelay(entry)
  // The words on the right not again under the event.
  const detail = EarlyEntry.detailBesideTime(entry)
  const standing = EarlyEntry.isUntilStanding(entry)
  return (
    <div className="plate">
      {standing ? <StandIcon className="plate__lead" /> : <span className={`tone-dot tone-dot--${entry.tone}`} />}
      <span className="plate__what">
        <span className="plate__event ellipsis">{entry.event}</span>
        {detail && (
          <span className="plate__detail ellipsis" title={detail}>
            {detail}
          </span>
        )}
      </span>
      {soon ? (
        <span className="plate__then tabular">
          <small>{t('in')}</small>
          {DurationText.clock(entry.delay ?? 0)}
        </span>
      ) : unread ? (
        // «через пару минут»: the trainer's words, not digits.
        <span className="plate__then plate__then--words ellipsis">{unread}</span>
      ) : (
        <span className="plate__then plate__then--now">{t('right away')}</span>
      )}
    </div>
  )
}

function StopPlate({ rule }: { rule: PlanRule }) {
  return (
    <div className="plate plate--stop">
      <DoNotEnterIcon className="plate__lead" />
      <span className="plate__what">
        <span className="plate__event ellipsis">{rule.title}</span>
        {rule.detail && (
          <span className="plate__detail ellipsis" title={rule.detail}>
            {rule.detail}
          </span>
        )}
      </span>
      <span className="plate__then plate__then--stop">{t('wait for quiet')}</span>
    </div>
  )
}

/// «Заметка к выходу», one line until clicked.
function NotePlate({ note }: { note: string }) {
  const [open, setOpen] = useState(false)
  return (
    <button type="button" className={'brief brief--note' + (open ? ' is-open' : '')} aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="brief__title">
        <ExitNoteIcon />
        {t('Note for the exit')}
        <span className="spacer" />
        <ChevronDownIcon className="brief__chevron" />
      </span>
      <span className={'brief__note' + (open ? '' : ' ellipsis')}>{note}</span>
    </button>
  )
}

/// In a break (and before the first exit): «Подготовить к выходу 7» — the next exit's triggers, then its conditions in
/// one dimmed line.
function PrepareBrief({ plan, exit }: { plan: TrainingPlan; exit: PlannedExit }) {
  const entries = TrainingPlan.earlyEntries(plan, exit)
  if (!exit.triggers.length && !entries.length) return null
  return (
    <section className="brief">
      <h4 className="brief__title">
        <TriggerIcon />
        {t('Get ready for exit %lld', exit.number)}
      </h4>
      {exit.triggers.map((trigger, index) => (
        <div key={index} className="plate plate--trigger">
          <TriggerIcon className="plate__lead" />
          <span className="plate__event">{capitalized(trigger)}</span>
        </div>
      ))}
      {entries.length > 0 && (
        <div className="brief__then">
          <EarlyEntryIcon />
          <span className="ellipsis">{t('On the exit: %@', entries.map(EarlyEntry.summary).join(' · '))}</span>
        </div>
      )}
    </section>
  )
}

function capitalized(text: string): string {
  const [first = '', ...rest] = Array.from(text)
  return first.toUpperCase() + rest.join('')
}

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

/// Only what matters now. Outside: the plan of this exit (its conditions and note are under the buttons). In a break:
/// the next exit.
function Info({ live }: { live: LiveSession }) {
  const exit = live.currentExit
  if (live.isBreak) return <div className="readout__info">{live.subtitle}</div>
  if (!exit || live.isFinished) return null
  return (
    <div className="readout__info">
      <span>{exit.isOpen ? t('Exit %lld · %@', exit.number, live.exitDescription) : t('Plan %@', live.exitDescription)}</span>
    </div>
  )
}

/// The next step (Space) and the false start (Backspace, ⌫ on the button). Outside, when the schedule says how long a
/// return still counts as a false start («в первые 20 секунд»), the false start counts that time down and then folds
/// away, leaving the row to «Вернулись». In the break after the last exit: «Завершить» and «Ещё выход».
function Transport({ live }: { live: LiveSession }) {
  const phase = live.phase
  const lastBreak = phase.kind === 'breakTime' && phase.nextExitIndex === null
  const left = live.falseStartLeft
  const window = live.falseStartWindow
  return (
    <div className="transport">
      {phase.kind === 'away' ? (
        <Step icon={<DoorStepIcon entering />} title={t('Back Inside')} keys="Space" tone="rest" onClick={() => void call('session.command', 'endExit')} />
      ) : SessionPhase.canGoOutside(phase) ? (
        <Step icon={<DoorStepIcon />} title={t('Outside|step')} keys="Space" tone="primary" onClick={() => void call('session.command', 'markBehindDoor')} />
      ) : phase.kind === 'breakTime' ? (
        <Step icon={<FinishIcon />} title={t('Finish')} keys="Space" tone="primary" onClick={() => void call('session.command', 'finish')} />
      ) : null}
      {lastBreak ? (
        <Step key="more" icon={<DoorStepIcon />} title={t('Another Exit')} tone="secondary" onClick={() => void call('session.command', 'startOpenExit')} />
      ) : (
        SessionPhase.canFalseStart(phase) && (
          <Step
            key="falseStart"
            icon={<FalseStartIcon />}
            title={t('False Start')}
            keys="⌫"
            hint="Backspace"
            tone="warn"
            gone={left === 0}
            countdown={left !== null && left > 0 && window ? { left, window } : null}
            onClick={() => void call('session.command', 'resetExit')}
          />
        )
      )}
    </div>
  )
}

/// Pink toward an exit, blue toward a break («Вернулись»), the false start quiet, «Ещё выход» plain. `countdown`: how
/// long the button is still there (the time in its label, a line along its bottom); `gone`: folded away.
function Step({
  icon,
  title,
  keys,
  hint,
  tone,
  gone = false,
  countdown = null,
  onClick,
}: {
  icon: ReactNode
  title: string
  keys?: string
  hint?: string
  tone: 'primary' | 'rest' | 'warn' | 'secondary'
  gone?: boolean
  countdown?: { left: number; window: number } | null
  onClick: () => void
}) {
  const shortcut = hint ?? keys
  return (
    <button
      className={`step step--${tone}` + (gone ? ' step--gone' : '') + (countdown ? ' step--counting' : '')}
      onClick={onClick}
      title={shortcut ? `${title} (${t(shortcut)})` : title}
      disabled={gone}
      tabIndex={gone ? -1 : undefined}
      aria-hidden={gone || undefined}
    >
      <span className="step__label">
        {icon}
        <span className="ellipsis">{title}</span>
        {countdown && <span className="step__countdown tabular">{DurationText.clock(Math.ceil(countdown.left))}</span>}
      </span>
      {keys && <Kbd keys={keys} />}
      {countdown && <span className="step__window" style={{ transform: `scaleX(${Math.min(1, countdown.left / countdown.window)})` }} />}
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
