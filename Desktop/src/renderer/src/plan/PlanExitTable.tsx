import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { EarlyEntry, PlannedExit, TrainingPlan } from '@core/models'
import {
  AddIcon,
  CheckIcon,
  ChevronUpDownIcon,
  DeleteIcon,
  DuplicateIcon,
  EarlyEntryIcon,
  ExitNoteIcon,
  LockIcon,
  MoveDownIcon,
  MoveUpIcon,
  SubtractIcon,
  TriggerIcon,
} from '../ui/icons'
import { Button, ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger, MenuItem, MenuSeparator, Tooltip } from '../ui/kit'
import { ExitMarksLine } from '../ui/ExitMarksLine'
import { DurationMenu, DurationPopover } from './DurationEditor'
import { PlanFormat, canDelete, canShift, moveExits, setBreakAfter, updateExit } from './planEdit'
import { ExitBadge } from './TrainerTextView'
import { trainerBreak, trainerExit, type PlanPointer, type PlanTextLink } from './trainerText'

type SetPlan = (next: TrainingPlan | ((current: TrainingPlan) => TrainingPlan)) => void

export interface ExitTableCommands {
  /// After the given exits (default: the selection); an empty list adds at the end.
  add: (after?: string[]) => void
  duplicate: (ids?: string[]) => void
  remove: (ids?: string[]) => void
  shift: (delta: -1 | 1) => void
}

/// The parsed exits as an editable table, one line per exit: its badge as at its line in the trainer's text (a plain
/// number: added here), the time behind the door, a break of its own (a quiet «—» follows the common one), and what goes
/// with it — «⚡ куртка · ключи  🏃 встала и пошла 2:00 · общие» (the inspector below the table edits them). A value the
/// owner changed is white, not the colour of the trainer's words. Click selects (Ctrl toggles, Shift extends), dragging
/// a row (anywhere outside its controls) reorders, right click offers duplicate / add below / delete; the toolbar below
/// repeats them.
export function PlanExitTable({
  plan,
  setPlan,
  link,
  fixedCount,
  selection,
  setSelection,
  pointer,
  onPoint,
  commands,
}: {
  plan: TrainingPlan
  setPlan: SetPlan
  link: PlanTextLink
  /// During a training: the first exits (done or running) stay where they are.
  fixedCount: number
  selection: string[]
  setSelection: (ids: string[]) => void
  pointer: PlanPointer | null
  onPoint: (target: PlanPointer, inside: boolean) => void
  commands: ExitTableCommands
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<string | null>(null)
  const [drag, setDrag] = useState<{ ids: string[]; drop: number | null } | null>(null)
  const selected = new Set(selection)
  const hasSelection = selection.length > 0

  // Keyboard first: the table has the focus when the dialog opens (Delete, arrows, Ctrl+D work at once).
  useEffect(() => {
    bodyRef.current?.focus({ preventScroll: true })
  }, [])

  // The selected row stays in view (keyboard, a click on a line in the text, a new or duplicated row), also when the
  // inspector opening under the table takes its room.
  const lastSelected = selection[selection.length - 1]
  useEffect(() => {
    const body = bodyRef.current
    if (!lastSelected || !body) return
    const reveal = () => body.querySelector<HTMLElement>(`[data-exit="${lastSelected}"]`)?.scrollIntoView({ block: 'nearest' })
    reveal()
    let height = body.clientHeight
    const observer = new ResizeObserver(() => {
      if (body.clientHeight !== height) reveal()
      height = body.clientHeight
    })
    observer.observe(body)
    return () => observer.disconnect()
  }, [lastSelected])

  const onRowPointerDown = (event: ReactPointerEvent<HTMLDivElement>, exit: PlannedExit, index: number) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement
    if (target.closest('button')) {
      if (!selected.has(exit.id)) setSelection([exit.id])
      anchor.current = exit.id
      return
    }
    event.preventDefault()
    bodyRef.current?.focus({ preventScroll: true })
    if (event.ctrlKey || event.metaKey) {
      setSelection(selected.has(exit.id) ? selection.filter((id) => id !== exit.id) : [...selection, exit.id])
      anchor.current = exit.id
      return
    }
    if (event.shiftKey && anchor.current) {
      const from = plan.exits.findIndex((item) => item.id === anchor.current)
      if (from >= 0) {
        const [a, b] = from < index ? [from, index] : [index, from]
        setSelection(plan.exits.slice(a, b + 1).map((item) => item.id))
        return
      }
    }
    const wasSelected = selected.has(exit.id)
    const ids = wasSelected ? plan.exits.filter((item) => selected.has(item.id)).map((item) => item.id) : [exit.id]
    if (!wasSelected) setSelection([exit.id])
    anchor.current = exit.id
    const movable = !plan.exits.slice(0, fixedCount).some((item) => ids.includes(item.id))

    // A press becomes a drag after a few pixels; a plain click on one of several selected rows selects just it.
    const startY = event.clientY
    let dragging = false
    let drop: number | null = null
    const move = (moveEvent: PointerEvent) => {
      if (!movable || (!dragging && Math.abs(moveEvent.clientY - startY) < 4)) return
      dragging = true
      const body = bodyRef.current
      if (!body) return
      const box = body.getBoundingClientRect()
      if (moveEvent.clientY < box.top + 24) body.scrollTop -= 10
      else if (moveEvent.clientY > box.bottom - 24) body.scrollTop += 10
      drop = Math.max(fixedCount, dropIndex(body, moveEvent.clientY))
      setDrag({ ids, drop })
    }
    const up = (upEvent: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      setDrag(null)
      if (dragging && drop !== null) {
        if (upEvent.type === 'pointercancel') return
        const at = drop
        setPlan((current) => moveExits(current, ids, at, fixedCount))
        setSelection(ids)
      } else if (!dragging && wasSelected) {
        setSelection([exit.id])
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const dropTop = drag && drag.drop !== null ? dropLineTop(bodyRef.current, drag.drop) : null
  const dragging = new Set(drag?.ids ?? [])

  return (
    <div className={'plan-table' + (TrainingPlan.hasExitMarks(plan) ? ' plan-table--ranges' : '') + (fixedCount > 0 ? ' plan-table--fixed' : '')} role="grid" aria-multiselectable>
      <div className="plan-table__head" role="row">
        <span role="columnheader">{t('№')}</span>
        <span role="columnheader">{t('Outside')}</span>
        <span role="columnheader">{t('Break After')}</span>
        <span role="columnheader">{t('Conditions')}</span>
      </div>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className={'plan-table__body' + (drag ? ' is-dragging' : '')} ref={bodyRef} tabIndex={-1} role="rowgroup">
            {plan.exits.map((exit, index) => (
              <ExitRow
                key={exit.id}
                plan={plan}
                exit={exit}
                index={index}
                link={link}
                fixed={index < fixedCount}
                selected={selected.has(exit.id)}
                pointed={(pointer?.kind === 'exit' || pointer?.kind === 'breakAfter') && pointer.id === exit.id}
                dragged={dragging.has(exit.id)}
                setPlan={setPlan}
                onPoint={onPoint}
                onPointerDown={(event) => onRowPointerDown(event, exit, index)}
                onContextMenu={() => {
                  if (!selected.has(exit.id)) setSelection([exit.id])
                }}
                commands={commands}
                canDelete={canDelete(plan, selected.has(exit.id) ? selection : [exit.id], fixedCount)}
              />
            ))}
            {dropTop !== null && <div className="plan-drop" style={{ top: dropTop }} />}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem icon={<AddIcon />} onSelect={() => commands.add([])}>
            {t('Add Exit')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <div className="plan-toolbar">
        <ToolButton icon={<AddIcon />} label={t('Add Exit') + ' (Ctrl+N)'} onClick={() => commands.add()} />
        <ToolButton icon={<SubtractIcon />} label={t('Delete selected') + ' (Del)'} disabled={!canDelete(plan, selection, fixedCount)} onClick={() => commands.remove()} />
        <span className="plan-toolbar__sep" />
        <ToolButton icon={<DuplicateIcon />} label={t('Duplicate') + ' (Ctrl+D)'} disabled={!hasSelection} onClick={() => commands.duplicate()} />
        <ToolButton icon={<MoveUpIcon />} label={t('Move up') + ' (Alt+↑)'} disabled={!canShift(plan, selection, -1, fixedCount)} onClick={() => commands.shift(-1)} />
        <ToolButton icon={<MoveDownIcon />} label={t('Move down') + ' (Alt+↓)'} disabled={!canShift(plan, selection, 1, fixedCount)} onClick={() => commands.shift(1)} />
      </div>
    </div>
  )
}

/// Insertion index (0…count) for a pointer at `y`: before the first row whose middle is below it.
function dropIndex(body: HTMLElement, y: number): number {
  const rows = [...body.querySelectorAll<HTMLElement>('[data-exit]')]
  for (let index = 0; index < rows.length; index++) {
    const box = rows[index].getBoundingClientRect()
    if (y < box.top + box.height / 2) return index
  }
  return rows.length
}

function dropLineTop(body: HTMLElement | null, drop: number): number | null {
  if (!body) return null
  const rows = [...body.querySelectorAll<HTMLElement>('[data-exit]')]
  if (!rows.length) return null
  if (drop < rows.length) return rows[drop].offsetTop - 1
  const last = rows[rows.length - 1]
  return last.offsetTop + last.offsetHeight - 1
}

function ToolButton({ icon, label, disabled, onClick }: { icon: ReactNode; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Tooltip content={label} side="top">
      <Button variant="subtle" size="sm" iconOnly className="plan-toolbar__button" icon={icon} aria-label={label} disabled={disabled} onClick={onClick} />
    </Tooltip>
  )
}

function ExitRow({
  plan,
  exit,
  index,
  link,
  fixed,
  selected,
  pointed,
  dragged,
  setPlan,
  onPoint,
  onPointerDown,
  onContextMenu,
  commands,
  canDelete,
}: {
  plan: TrainingPlan
  exit: PlannedExit
  index: number
  link: PlanTextLink
  fixed: boolean
  selected: boolean
  /// The pointer is over it, here or in the trainer's text.
  pointed: boolean
  dragged: boolean
  setPlan: SetPlan
  onPoint: (target: PlanPointer, inside: boolean) => void
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
  onContextMenu: () => void
  commands: ExitTableCommands
  canDelete: boolean
}) {
  const number = (
    <span className="plan-cell--num" role="gridcell">
      {fixed && <LockIcon className="plan-cell__lock" />}
      {link.ordinals.has(exit.id) ? <ExitBadge number={exit.number} filled={pointed || selected} /> : <span className="plan-cell__manual tabular">{exit.number}</span>}
    </span>
  )
  const tip = summaryTip(plan, exit)
  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (open) onContextMenu()
      }}
    >
      <ContextMenuTrigger asChild>
        <div
          className={'plan-row' + (selected ? ' is-selected' : '') + (pointed ? ' is-pointed' : '') + (dragged ? ' is-dragged' : '')}
          data-exit={exit.id}
          role="row"
          aria-selected={selected}
          onPointerDown={onPointerDown}
          onPointerEnter={() => onPoint({ kind: 'exit', id: exit.id }, true)}
          onPointerLeave={() => onPoint({ kind: 'exit', id: exit.id }, false)}
        >
          {fixed ? <Tooltip content={t('This exit is done or running: it can be changed, but not removed or moved')}>{number}</Tooltip> : number}
          <span role="gridcell">
            <DurationCell exit={exit} trainer={trainerExit(link, exit)} setPlan={setPlan} />
          </span>
          <span
            role="gridcell"
            onPointerEnter={() => onPoint({ kind: 'breakAfter', id: exit.id }, true)}
            onPointerLeave={(event) => {
              // Back to the row, or off it.
              onPoint({ kind: 'breakAfter', id: exit.id }, false)
              const row = event.currentTarget.parentElement
              if (event.relatedTarget instanceof Node && row?.contains(event.relatedTarget)) onPoint({ kind: 'exit', id: exit.id }, true)
            }}
          >
            {/* After the last exit the training ends: nothing to set. */}
            {index < plan.exits.length - 1 && <BreakCell plan={plan} exit={exit} trainerValue={trainerBreak(link, exit)} setPlan={setPlan} />}
          </span>
          <Tooltip content={<span className="plan-tip">{tip}</span>}>
            <span role="gridcell" className="plan-cell--summary">
              <ExitSummary plan={plan} exit={exit} />
            </span>
          </Tooltip>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem icon={<DuplicateIcon />} onSelect={() => commands.duplicate()}>
          {t('Duplicate')}
        </ContextMenuItem>
        <ContextMenuItem icon={<AddIcon />} onSelect={() => commands.add()}>
          {t('Add Exit Below')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem icon={<DeleteIcon />} danger disabled={!canDelete} onSelect={() => commands.remove()}>
          {t('Delete')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/// Time behind the door: pink value (white once it is not the trainer's); click → minutes and seconds or a preset. An
/// exit of several times: «50 мин – 1 ч 30 мин», a small line with its marks under it.
function DurationCell({ exit, trainer, setPlan }: { exit: PlannedExit; trainer: PlannedExit | null; setPlan: SetPlan }) {
  // The marks the exit had when its time editor opened: a time typed digit by digit passes under them on the way.
  const marksWhenOpened = useRef<number[] | null>(null)
  const marked = PlannedExit.hasMarks(exit)
  const edited = trainer !== null && PlannedExit.timeText(trainer) !== PlannedExit.timeText(exit)
  const value = t('Exit %lld · %@', exit.number, PlannedExit.durationDescription(exit))
  return (
    <DurationPopover
      value={exit.duration}
      onOpenChange={(open) => {
        marksWhenOpened.current = open ? exit.marks : null
      }}
      onChange={(next) => {
        const duration = Math.max(0, next ?? exit.duration)
        setPlan((current) => updateExit(current, exit.id, marksWhenOpened.current ? { duration, marks: marksWhenOpened.current } : { duration }))
      }}
      title={t('Exit %lld — Outside', exit.number)}
      presets={PlanFormat.exitPresets}
      tint="exit"
      tooltip={edited ? t('%@ · trainer wrote %@', value, PlannedExit.timeText(trainer)) : value}
    >
      <button type="button" className={'plan-value plan-value--exit tabular' + (edited ? ' is-edited' : '') + (marked ? ' plan-value--marked' : '')}>
        <span className="plan-value__line">
          <span className="ellipsis">{PlannedExit.timeText(exit)}</span>
          <ChevronUpDownIcon className="plan-value__chevron" />
        </span>
        {marked && <ExitMarksLine className="plan-value__marks" marks={exit.marks} duration={exit.duration} elapsed={null} labels={false} />}
      </button>
    </DurationPopover>
  )
}

/// Break after an exit: a quiet «—» follows the common break (a click sets one of its own), a blue «5 мин ⌄» is the
/// exit's own break, white once the owner set it.
function BreakCell({ plan, exit, trainerValue, setPlan }: { plan: TrainingPlan; exit: PlannedExit; trainerValue: number | null; setPlan: SetPlan }) {
  const own = exit.breakAfter
  const edited = trainerValue !== null && trainerValue !== (own ?? plan.defaultBreak)
  const set = (value: number | null) => setPlan((current) => setBreakAfter(current, exit.id, value))
  const base = own === null ? t('Break after exit %lld — default. Choose a value to give it its own break', exit.number) : t('Own break after exit %lld', exit.number)
  return (
    <DurationMenu
      tooltip={edited ? t('%@ · trainer wrote %@', base, DurationText.short(trainerValue)) : base}
      items={
        <>
          <MenuItem icon={own === null ? <CheckIcon /> : null} onSelect={() => set(null)}>
            {t('Default — %@', DurationText.short(plan.defaultBreak))}
          </MenuItem>
          <MenuSeparator />
          {PlanFormat.breakPresets
            .filter((preset) => preset !== plan.defaultBreak)
            .map((preset) => (
              <MenuItem key={preset} icon={own === preset ? <CheckIcon /> : null} onSelect={() => set(preset)}>
                {DurationText.short(preset)}
              </MenuItem>
            ))}
        </>
      }
      editor={{
        value: own,
        onChange: set,
        title: t('Break After Exit %lld', exit.number),
        presets: PlanFormat.breakPresets,
        defaultValue: plan.defaultBreak,
        tint: 'break',
      }}
    >
      <button type="button" className={'plan-value tabular' + (own === null ? ' plan-value--common' : ' plan-value--own' + (edited ? ' is-edited' : ''))} aria-label={base}>
        <span className="plan-value__line">
          {own === null ? '—' : PlanFormat.cell(own)}
          <ChevronUpDownIcon className="plan-value__chevron" />
        </span>
      </button>
    </DurationMenu>
  )
}

/// What goes with the exit, in one line: «⚡ куртка · ключ  🏃 встала и пошла 1:00 · общие  💬 заметка». Nothing where
/// there is nothing.
function ExitSummary({ plan, exit }: { plan: TrainingPlan; exit: PlannedExit }) {
  const entries = TrainingPlan.earlyEntries(plan, exit)
  const note = PlannedExit.noteText(exit)
  return (
    <>
      {exit.triggers.length > 0 && (
        <span className="plan-sum plan-sum--trigger">
          <TriggerIcon />
          {exit.triggers.join(' · ')}
        </span>
      )}
      {entries.length > 0 && (
        <span className="plan-sum plan-sum--entry">
          <EarlyEntryIcon />
          {entries.map(PlanFormat.entryWords).join(' · ')}
          {TrainingPlan.usesCommonEarlyEntries(plan, exit) && <span className="plan-sum__common"> {t('· common')}</span>}
        </span>
      )}
      {note !== null && (
        <span className="plan-sum plan-sum--note">
          <ExitNoteIcon />
          {note.replace(/\s*\n\s*/g, ' ')}
        </span>
      )}
    </>
  )
}

/// The summary in full, for the tooltip.
function summaryTip(plan: TrainingPlan, exit: PlannedExit): string {
  const entries = TrainingPlan.earlyEntries(plan, exit)
  const note = PlannedExit.noteText(exit)
  const parts = [
    exit.triggers.length > 0 && '⚡ ' + exit.triggers.join(' · '),
    entries.length > 0 && '🏃 ' + entries.map(EarlyEntry.summary).join(' · '),
    note !== null && '📝 ' + note,
  ].filter((part) => part !== false)
  return parts.length ? parts.join('\n') : t('Select the row to add triggers, conditions and a note')
}
