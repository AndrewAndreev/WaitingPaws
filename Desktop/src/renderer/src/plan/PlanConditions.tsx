import { useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { EarlyEntry, PlannedExit, TrainingPlan, type CommonEntriesScope, type EarlyEntryTone } from '@core/models'
import { AddIcon, CheckIcon, CloseIcon, EarlyEntryIcon, ExitNoteIcon, TriggerIcon } from '../ui/icons'
import { Button, Checkbox, Menu, MenuContent, MenuItem, MenuTrigger, Segmented, Tooltip } from '../ui/kit'
import { DurationPopover, FlyoutTooltip } from './DurationEditor'
import { PlanFormat, addTrigger, editEarlyEntries, editableEntries, removeTrigger, setUsesCommonEntries, updateExit } from './planEdit'
import type { PlanPointer } from './trainerText'

type SetPlan = (next: TrainingPlan | ((current: TrainingPlan) => TrainingPlan)) => void

// MARK: - The common conditions

type ScopeChoice = CommonEntriesScope | 'custom'

/// The common conditions the trainer wrote for the whole training, in the card's words («встала и пошла 1:00 · легла
/// 0:20»), and the exits they go to: «Ко всем · К длинным ≥ 1 мин · Выбрать». «Выбрать» leaves it to the «Общие условия»
/// box of every exit in the inspector.
export function CommonEntriesBar({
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
  // «Выбрать» was clicked: the exits are ticked one by one from here on.
  const [picking, setPicking] = useState(false)
  const scope = TrainingPlan.commonEntriesScope(plan)
  const words = plan.commonEarlyEntries.map(PlanFormat.entryWords).join(' · ')
  return (
    <div className="plan-common">
      <div
        className={'plan-common__bar' + (pointer?.kind === 'commonConditions' ? ' is-lit' : '')}
        onPointerEnter={() => onPoint({ kind: 'commonConditions' }, true)}
        onPointerLeave={() => onPoint({ kind: 'commonConditions' }, false)}
      >
        <EarlyEntryIcon className="plan-common__icon" />
        <Tooltip content={words}>
          <span className="ellipsis grow">{words}</span>
        </Tooltip>
        <Tooltip content={t('“Pick”: tick “Common conditions” on the exits you want below')}>
          <div role="group" aria-label={t('Which exits')} className="plan-common__scope">
            <Segmented<ScopeChoice>
              value={picking || scope === null ? 'custom' : scope}
              options={[
                { value: 'all', label: t('All exits') },
                { value: 'long', label: t('Long ones ≥ 1 min') },
                { value: 'custom', label: t('Choose') },
              ]}
              onChange={(choice) => {
                setPicking(choice === 'custom')
                if (choice !== 'custom') setPlan((current) => TrainingPlan.applyCommonEarlyEntries(current, choice))
              }}
            />
          </div>
        </Tooltip>
      </div>
    </div>
  )
}

// MARK: - Inspector of the selected exit

/// Under the table: the selected exit's triggers, conditions for coming back early and note, side by side, the values in
/// the colours of the trainer's words beside them (a trigger amber, a condition's time blue). No words about the fields:
/// her text shows what each is. Changing one of the training's common conditions gives the exit its own copy (the other
/// exits keep theirs).
export function ExitInspector({ plan, setPlan, exitId }: { plan: TrainingPlan; setPlan: SetPlan; exitId: string }) {
  const exit = plan.exits.find((item) => item.id === exitId)
  if (!exit) return null
  return (
    <div className="plan-inspector">
      <TriggersEditor exit={exit} setPlan={setPlan} />
      <EntriesEditor plan={plan} exit={exit} setPlan={setPlan} />
      <NoteEditor exit={exit} setPlan={setPlan} />
    </div>
  )
}

function InspectorTitle({ icon, tone, children, trailing, help }: { icon: ReactNode; tone: string; children: string; trailing?: string; help?: string }) {
  const title = (
    <h4 className={`plan-inspector__title plan-inspector__title--${tone}`}>
      {icon}
      {children}
      {trailing && <span className="plan-inspector__trailing">{trailing}</span>}
    </h4>
  )
  return help ? (
    <Tooltip content={help} side="top">
      {title}
    </Tooltip>
  ) : (
    title
  )
}

function TriggersEditor({ exit, setPlan }: { exit: PlannedExit; setPlan: SetPlan }) {
  const [text, setText] = useState('')
  const typed = useRef('')
  typed.current = text
  const commit = (id: string) => {
    const trigger = typed.current
    if (trigger.trim()) setPlan((current) => addTrigger(current, id, trigger))
    typed.current = ''
    setText('')
  }
  // Another row clicked with a trigger still in the field: it is this exit's.
  useEffect(() => {
    const id = exit.id
    return () => commit(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exit.id])
  return (
    <section>
      <InspectorTitle icon={<TriggerIcon />} tone="trigger" help={t('What to take or do on the way out: jacket, shoes, jingle the keys')}>
        {t('Triggers')}
      </InspectorTitle>
      {exit.triggers.length > 0 && (
        <div className="plan-chips">
          {exit.triggers.map((trigger, index) => (
            <span key={`${index}-${trigger}`} className="plan-chip">
              <span>{trigger}</span>
              <button type="button" aria-label={t('Remove “%@”', trigger)} title={t('Remove “%@”', trigger)} onClick={() => setPlan((current) => removeTrigger(current, exit.id, index))}>
                <CloseIcon />
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        className="input"
        value={text}
        placeholder={t('Add…')}
        aria-label={t('Add…')}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
            event.preventDefault()
            commit(exit.id)
          } else if (event.key === 'Escape' && text !== '') {
            // The first Esc empties the field, the next one closes the dialog.
            event.preventDefault()
            event.stopPropagation()
            setText('')
          }
        }}
        onBlur={() => commit(exit.id)}
      />
    </section>
  )
}

function EntriesEditor({ plan, exit, setPlan }: { plan: TrainingPlan; exit: PlannedExit; setPlan: SetPlan }) {
  const entries = editableEntries(plan, exit)
  const common = TrainingPlan.usesCommonEarlyEntries(plan, exit)
  // A new condition's field takes the focus; left empty, the condition goes away again.
  const [fresh, setFresh] = useState<number | null>(null)
  useEffect(() => setFresh(null), [exit.id])
  const edit = (index: number, patch: Partial<EarlyEntry>) =>
    setPlan((current) => editEarlyEntries(current, exit.id, (list) => list.map((entry, other) => (other === index ? { ...entry, ...patch } : entry))))
  const remove = (index: number) => setPlan((current) => editEarlyEntries(current, exit.id, (list) => list.filter((_, other) => other !== index)))
  return (
    <section className="plan-entries">
      <InspectorTitle icon={<EarlyEntryIcon />} tone="entry" trailing={common ? t('common|plural') : undefined}>
        {t('Coming back early')}
      </InspectorTitle>
      {entries.map((entry, index) => (
        // By position: a common condition's own copy has a new id, its field keeps the focus.
        <div key={index} className="plan-entry">
          <ToneMenu tone={entry.tone} onChange={(tone) => edit(index, { tone })} />
          <input
            className="input"
            value={entry.event}
            autoFocus={fresh === index}
            placeholder={t('Stood up and walked')}
            aria-label={t('Coming back early')}
            onChange={(event) => edit(index, { event: event.target.value })}
            onBlur={(event) => {
              // On to its own colour, time or ✕: still being filled in.
              if (event.relatedTarget instanceof Node && event.currentTarget.parentElement?.contains(event.relatedTarget)) return
              if (fresh === index && event.target.value.trim() === '') remove(index)
              setFresh(null)
            }}
          />
          <DurationPopover
            value={entry.delay ?? 0}
            onChange={(value) => edit(index, { delay: value !== null && value > 0 ? value : null })}
            title={t('Come in after')}
            presets={PlanFormat.entryPresets}
            zeroLabel={t('right away')}
            tint="break"
            tooltip={t('Come in after')}
          >
            <button type="button" className="btn btn--sm plan-entry__delay tabular">
              {EarlyEntry.delayDescription(entry)}
            </button>
          </DurationPopover>
          <Tooltip content={t('Remove condition')}>
            <Button variant="subtle" size="sm" iconOnly className="plan-entry__remove" icon={<CloseIcon />} aria-label={t('Remove condition')} onClick={() => remove(index)} />
          </Tooltip>
          {/* The trainer's words after the time («от начала движения…»), only where she wrote some. */}
          {entry.detail !== null && entry.detail !== '' && (
            <input className="plan-entry__detail" value={entry.detail} aria-label={t('Note')} spellCheck={false} onChange={(event) => edit(index, { detail: event.target.value === '' ? null : event.target.value })} />
          )}
        </div>
      ))}
      <div className="plan-entries__more">
        <Button
          variant="link"
          size="sm"
          icon={<AddIcon />}
          onClick={() => {
            setFresh(entries.length)
            setPlan((current) => editEarlyEntries(current, exit.id, (list) => [...list, EarlyEntry.make({ event: '', delay: 30 })]))
          }}
        >
          {t('Own condition')}
        </Button>
        {plan.commonEarlyEntries.length > 0 &&
          (exit.earlyEntries.length === 0 ? (
            <Tooltip content={t('Conditions the trainer wrote for the whole training')}>
              <span>
                <Checkbox checked={exit.usesCommonEarlyEntries} onChange={(value) => setPlan((current) => setUsesCommonEntries(current, exit.id, value))}>
                  {t('Common conditions')}
                </Checkbox>
              </span>
            </Tooltip>
          ) : (
            <Button variant="link" size="sm" onClick={() => setPlan((current) => setUsesCommonEntries(current, exit.id, true))}>
              {t('Use common')}
            </Button>
          ))}
      </div>
    </section>
  )
}

/// The trainer's colour of a condition: a dot that opens «🟡 Жёлтый · 🟢 Зелёный · Без цвета».
function ToneMenu({ tone, onChange }: { tone: EarlyEntryTone; onChange: (tone: EarlyEntryTone) => void }) {
  const tones: { value: EarlyEntryTone; label: string }[] = [
    { value: 'yellow', label: t('🟡 Yellow') },
    { value: 'green', label: t('🟢 Green') },
    { value: 'plain', label: t('No color') },
  ]
  const [open, setOpen] = useState(false)
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <FlyoutTooltip content={t('The condition’s color, as the trainer marked it')} open={open}>
        <MenuTrigger asChild>
          <button type="button" className={`plan-tone plan-tone--${tone}`} aria-label={`${t('Color')}: ${tones.find((item) => item.value === tone)?.label ?? ''}`} />
        </MenuTrigger>
      </FlyoutTooltip>
      <MenuContent>
        {tones.map((item) => (
          <MenuItem key={item.value} icon={item.value === tone ? <CheckIcon /> : null} onSelect={() => onChange(item.value)}>
            {item.label}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

function NoteEditor({ exit, setPlan }: { exit: PlannedExit; setPlan: SetPlan }) {
  return (
    <section>
      <InspectorTitle icon={<ExitNoteIcon />} tone="note">
        {t('Note')}
      </InspectorTitle>
      <textarea
        className="textarea plan-inspector__note"
        value={exit.note ?? ''}
        aria-label={t('Note')}
        onChange={(event) => {
          const note = event.target.value
          setPlan((current) => updateExit(current, exit.id, { note: note === '' ? null : note }))
        }}
      />
    </section>
  )
}
