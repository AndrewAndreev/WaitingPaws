import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { t } from '@shared/i18n'
import { TrainingPlan } from '@core/models'
import { TrainingSession, type TrainingSessionSnapshot } from '@core/trainingSession'
import { startPending, startTitle } from '../actions'
import { useSize } from '../history/useSize'
import { isConfigured } from '../model'
import { call, toast, ui, useApp } from '../store'
import { CheckIcon, CloseIcon, PlayFilledIcon, SourcePaneFilledIcon, SourcePaneIcon, WarningFilledIcon } from '../ui/icons'
import { Button, Checkbox, Dialog, Tooltip } from '../ui/kit'
import { CommonEntriesBar, ExitInspector } from './PlanConditions'
import { PlanExitTable, type ExitTableCommands } from './PlanExitTable'
import { PlanForm } from './PlanForm'
import { addExit, deleteExits, duplicateExits, selectedIndices, shiftExits } from './planEdit'
import { TrainerTextView } from './TrainerTextView'
import { planTextLink, samePointer, type PlanPointer } from './trainerText'
import { flushPendingPlan, usePendingPlan } from './usePendingPlan'
import '../styles/plan.css'

type SetPlan = (next: TrainingPlan | ((current: TrainingPlan) => TrainingPlan)) => void

/// The plan to check, the dialog over the training page right after a paste (port of `MacPlanReviewSheet`): the
/// trainer's text on the left as she wrote it, the plan made of it on the right — the training's name as the title
/// (edited in place), the trainers, date and common break without labels, the parsed exits as an editable table, the
/// selected exit's triggers, conditions and note under it, «Готово» and «Начать тренировку» at the bottom; «Готово»
/// (Esc) and ✕ keep the plan on the training page without starting. The two sides are linked both ways: every exit line
/// carries its row's number, a selected row lights its lines, a line under the pointer lights its row's number (a click
/// selects the row), a chip or cell under the pointer lights its line. A value the owner changed is white in the table
/// while the text keeps the trainer's words, struck through. Every edit goes straight to the waiting plan.
export function PlanReviewDialog() {
  const { plan, setPlan } = usePendingPlan()
  if (!plan) return null
  const start = async () => {
    if (!TrainingPlan.isValid(plan)) return
    await flushPendingPlan(plan)
    await startPending()
  }
  return <PlanDialog plan={plan} setPlan={setPlan} onStart={() => void start()} onDone={() => ui.set({ reviewingPlan: false })} />
}

/// The running training's schedule in the same dialog («Изменить расписание»): edits stay in a draft until
/// «Сохранить» (`session.updatePlan`). The exits already done and the current one keep their place.
export function SessionPlanDialog() {
  const session = useApp().session as TrainingSessionSnapshot | null
  const [draft, setDraft] = useState<TrainingPlan | null>(() => (session?.plan as TrainingPlan | undefined) ?? null)
  if (!session || !draft) return null
  const close = () => ui.set({ editingSessionPlan: false })
  // Functional: the inspector may send two edits from one event (a trigger typed in, then the note).
  const setPlan: SetPlan = (next) =>
    setDraft((current) => {
      if (!current) return current
      const value = TrainingPlan.keepingCommonEntriesScope(typeof next === 'function' ? next(current) : next, current)
      return TrainingSession.canUpdatePlan(session, value) ? value : current
    })
  const save = async () => {
    if (await call('session.updatePlan', draft)) close()
    else toast({ title: t("Exits already done and the current one can't be removed or moved."), kind: 'warning' })
  }
  return <PlanDialog plan={draft} setPlan={setPlan} fixedExits={TrainingSession.fixedExitCount(session)} onStart={() => void save()} onDone={close} />
}

/// The trainer's text beside the table: open unless the owner folded it away.
const SHOWS_SOURCE_KEY = 'wp.plan.showsSource'

function readShowsSource(): boolean {
  try {
    return localStorage.getItem(SHOWS_SOURCE_KEY) !== '0'
  } catch {
    return true
  }
}

/// The text's width by its edge; the table keeps its least width on a small window.
const SOURCE_MIN = 300
const SOURCE_MAX = 620
const TABLE_MIN = 600

function PlanDialog({
  plan,
  setPlan,
  fixedExits,
  onStart,
  onDone,
}: {
  plan: TrainingPlan
  setPlan: SetPlan
  /// During a training: how many exits from the start are done or running (can't be removed or moved).
  fixedExits?: number
  onStart: () => void
  onDone: () => void
}) {
  const running = fixedExits !== undefined
  const fixed = fixedExits ?? 0
  const [rawSelection, setSelection] = useState<string[]>([])
  const [pointer, setPointer] = useState<PlanPointer | null>(null)
  const [showsSource, setShowsSource] = useState(readShowsSource)
  // The text has been beside the table in this dialog: folded away, it leaves its room to the table and the dialog
  // stays as wide.
  const [wide, setWide] = useState(showsSource)
  const [sourceWidth, setSourceWidth] = useState(420)
  const [panes, panesRef] = useSize<HTMLDivElement>()
  const rootRef = useRef<HTMLDivElement>(null)

  const link = useMemo(() => planTextLink(plan), [plan])
  const ids = new Set(plan.exits.map((exit) => exit.id))
  const selection = rawSelection.filter((id) => ids.has(id))
  const valid = TrainingPlan.isValid(plan)
  const source = link.hasText && showsSource
  const widest = Math.max(SOURCE_MIN, Math.min(SOURCE_MAX, panes.width > 0 ? panes.width - 1 - TABLE_MIN : SOURCE_MAX))
  const width = Math.min(widest, Math.max(SOURCE_MIN, sourceWidth))

  /// The pointer over `target` on the plan's side, or off it.
  const point = (target: PlanPointer, inside: boolean) =>
    setPointer((current) => (inside ? target : samePointer(current, target) ? null : current))

  const toggleSource = () => {
    setWide(true)
    setShowsSource(!showsSource)
    try {
      localStorage.setItem(SHOWS_SOURCE_KEY, showsSource ? '0' : '1')
    } catch {
      // A private window: only for this dialog.
    }
  }

  const start = () => {
    if (valid) onStart()
  }

  const commands: ExitTableCommands = {
    add: (after = selection) => {
      const edit = addExit(plan, after, fixed)
      setPlan(edit.plan)
      setSelection(edit.selection)
    },
    duplicate: (from = selection) => {
      const edit = duplicateExits(plan, from, fixed)
      if (!edit) return
      setPlan(edit.plan)
      setSelection(edit.selection)
    },
    remove: (from = selection) => {
      const edit = deleteExits(plan, from, fixed)
      if (!edit) return
      setPlan(edit.plan)
      setSelection(edit.selection)
    },
    shift: (delta) => {
      const next = shiftExits(plan, selection, delta, fixed)
      if (next) setPlan(next)
    },
  }

  const onKey = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null
    const dialog = rootRef.current?.closest('[role="dialog"]')
    // A menu or a flyout open over the dialog has its own keys.
    if (!target || (target !== document.body && !dialog?.contains(target)) || document.querySelector('[role="menu"], .duration-editor')) return
    const typing = target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
    const ctrl = event.ctrlKey || event.metaKey
    const handled = () => {
      event.preventDefault()
      event.stopPropagation()
    }
    if (ctrl && !event.shiftKey && !event.altKey) {
      if (event.key === 'Enter') {
        handled()
        // What is being typed goes into the plan first (a trigger is added when its field is left).
        if (typing) target.blur()
        window.setTimeout(() => latest.current.start())
      } else if (isLetter(event, 'n')) {
        handled()
        commands.add()
      } else if (isLetter(event, 'd')) {
        handled()
        commands.duplicate()
      } else if (isLetter(event, 'a') && !typing) {
        handled()
        setSelection(plan.exits.map((exit) => exit.id))
      }
      return
    }
    // The rest is about the table's rows: not while a field or a button elsewhere has the keyboard.
    if (typing || ctrl || event.shiftKey || target.closest('.plan-inspector, .plan-common, .plan-form, .plan-head, .dialog__footer')) return
    const up = event.key === 'ArrowUp'
    if (up || event.key === 'ArrowDown') {
      handled()
      if (event.altKey) return commands.shift(up ? -1 : 1)
      const indices = selectedIndices(plan, selection)
      const next = !indices.length ? (up ? plan.exits.length - 1 : 0) : up ? indices[0] - 1 : indices[indices.length - 1] + 1
      const exit = plan.exits[Math.min(plan.exits.length - 1, Math.max(0, next))]
      if (exit) setSelection([exit.id])
    } else if (!event.altKey && (event.key === 'Delete' || event.key === 'Backspace') && selection.length) {
      handled()
      commands.remove()
    }
  }
  const latest = useRef({ onKey, start })
  latest.current = { onKey, start }
  // On the window, before the app's own shortcuts: the keys work wherever the focus is in the dialog, also on nothing
  // (after a click on the trainer's text).
  useEffect(() => {
    const listener = (event: KeyboardEvent) => latest.current.onKey(event)
    window.addEventListener('keydown', listener, true)
    return () => window.removeEventListener('keydown', listener, true)
  }, [])

  const onSplitterDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const move = (moveEvent: PointerEvent) => setSourceWidth(Math.min(widest, Math.max(SOURCE_MIN, width + moveEvent.clientX - startX)))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      document.body.classList.remove('is-resizing-columns')
    }
    document.body.classList.add('is-resizing-columns')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  return (
    <Dialog open bare onOpenChange={(open) => !open && onDone()} title={running ? t('Training Schedule') : plan.title} width={wide && link.hasText ? 1220 : 900} height={760}>
      <div className="plan-review" ref={rootRef}>
        <header className="plan-head">
          {link.hasText && (
            <Tooltip content={showsSource ? t('Hide Trainer’s Text') : t('Show Trainer’s Text')}>
              <Button
                variant="subtle"
                iconOnly
                icon={showsSource ? <SourcePaneFilledIcon /> : <SourcePaneIcon />}
                aria-label={showsSource ? t('Hide Trainer’s Text') : t('Show Trainer’s Text')}
                aria-pressed={showsSource}
                onClick={toggleSource}
              />
            </Tooltip>
          )}
          {!valid && (
            <Tooltip content={t('No Exits in the Schedule')}>
              <WarningFilledIcon className="plan-head__warning" aria-label={t('No Exits in the Schedule')} />
            </Tooltip>
          )}
          <input
            className="plan-head__title"
            value={plan.title}
            placeholder={t('Training')}
            aria-label={t('Name')}
            spellCheck={false}
            onChange={(event) => setPlan((current) => ({ ...current, title: event.target.value }))}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) event.currentTarget.blur()
            }}
          />
          {!running && (
            <Tooltip content={t('Close')}>
              <Button variant="subtle" iconOnly className="dialog__close" icon={<CloseIcon />} aria-label={t('Close')} onClick={onDone} />
            </Tooltip>
          )}
        </header>
        <div className="plan-review__split" ref={panesRef}>
          {link.hasText && (
            <section
              className={'plan-source' + (source ? '' : ' is-folded')}
              style={{ width: width + 1, marginLeft: source ? 0 : -(width + 1) }}
              aria-label={t('Trainer’s Text')}
              aria-hidden={!source}
            >
              <TrainerTextView
                className="plan-source__text"
                plan={plan}
                lit={new Set(selection)}
                dimmed={NONE}
                focusExit={plan.exits.find((exit) => selection.includes(exit.id))?.id ?? null}
                pointed={pointer}
                onPoint={setPointer}
                onSelectExit={(id) => setSelection([id])}
              />
              <div className="plan-splitter" role="separator" aria-orientation="vertical" onPointerDown={onSplitterDown} />
            </section>
          )}
          <section className="plan-editor">
            <PlanForm plan={plan} setPlan={setPlan} pointer={pointer} onPoint={point} />
            {plan.commonEarlyEntries.length > 0 && <CommonEntriesBar plan={plan} setPlan={setPlan} pointer={pointer} onPoint={point} />}
            <PlanExitTable
              plan={plan}
              setPlan={setPlan}
              link={link}
              fixedCount={fixed}
              selection={selection}
              setSelection={setSelection}
              pointer={pointer}
              onPoint={point}
              commands={commands}
            />
            {selection.length === 1 && <ExitInspector plan={plan} setPlan={setPlan} exitId={selection[0]} />}
          </section>
        </div>
        <footer className="dialog__footer plan-review__footer">
          {running ? (
            <>
              <Tooltip content={t('Close without changes · Esc')} side="top">
                <Button onClick={onDone}>{t('Cancel|verb')}</Button>
              </Tooltip>
              <Button variant="primary" icon={<CheckIcon />} shortcut="Ctrl+Enter" disabled={!valid} onClick={start}>
                {t('Save')}
              </Button>
            </>
          ) : (
            <PendingButtons valid={valid} onStart={start} onDone={onDone} />
          )}
        </footer>
      </div>
    </Dialog>
  )
}

const NONE: ReadonlySet<string> = new Set()

/// Ctrl+letter, in the Russian layout too.
function isLetter(event: KeyboardEvent, letter: string): boolean {
  const key = event.key.toLowerCase()
  return /^[ -~]$/.test(key) ? key === letter : event.code === `Key${letter.toUpperCase()}`
}

/// Whether the training is recorded is the box's; the button only starts it, as on the Mac. The plan's numbers are the
/// rows' and the card's on the training page: none here.
function PendingButtons({ valid, onStart, onDone }: { valid: boolean; onStart: () => void; onDone: () => void }) {
  const app = useApp()
  return (
    <>
      {isConfigured(app.settings) && (
        <Tooltip content={t('Record the camera during the training')} side="top">
          <span className="plan-review__record">
            <Checkbox checked={app.settings.autoRecord} onChange={(autoRecord) => void call('settings.update', { autoRecord })}>
              {t('Record video')}
            </Checkbox>
          </span>
        </Tooltip>
      )}
      <Tooltip content={t('Keep the schedule in the main window and adjust it on the timeline · Esc')} side="top">
        <Button onClick={onDone}>{t('Done')}</Button>
      </Tooltip>
      <Button variant="primary" icon={<PlayFilledIcon />} shortcut="Ctrl+Enter" disabled={!valid} onClick={onStart}>
        {startTitle(app)}
      </Button>
    </>
  )
}
