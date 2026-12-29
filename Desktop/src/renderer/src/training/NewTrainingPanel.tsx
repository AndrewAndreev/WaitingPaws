import { useMemo, useState } from 'react'
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { TrainingPlan } from '@core/models'
import { PlanParser } from '@core/planParser'
import { call, ui, useApp, useStore } from '../store'
import { formatTime, isConfigured } from '../model'
import { pasteSchedule, startPending } from '../actions'
import { ChevronDownIcon, ChecklistIcon, CloseIcon, FullPictureIcon, MoreIcon, PasteIcon, PlayFilledIcon, RecordIcon, VideoIcon } from '../ui/icons'
import { Button, Checkbox, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Tooltip } from '../ui/kit'
import { TrainerTextView } from '../plan/TrainerTextView'
import { TrainerTextFold, useTrainerTextOpen } from './TrainerTextFold'

const NONE: ReadonlySet<string> = new Set()

/// Right panel before a session (the Mac's `NewTrainingPanel`): one button «Вставить расписание» (the trainer's text may
/// also be dropped on the panel), or the pasted plan with «Начать тренировку» and the trainer's text under it — the
/// pointer over a line lights its block on the timeline, and a block its lines; at the bottom «Без тренировки ▾».
export function NewTrainingPanel() {
  const app = useApp()
  const plan = app.pendingPlan as TrainingPlan | null
  const [targeted, setTargeted] = useState(false)
  return (
    <div
      className={'new-training' + (targeted ? ' is-targeted' : '')}
      onDragOver={(event) => {
        event.preventDefault()
        setTargeted(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTargeted(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        setTargeted(false)
        const text = event.dataTransfer.getData('text/plain')
        if (text && TrainingPlan.isValid(PlanParser.parse(text))) void pasteSchedule(text)
      }}
    >
      <h2 className="h2">{t('New Training')}</h2>
      {plan ? (
        <>
          <TodayCard plan={plan} />
          {plan.rawText.trim() !== '' && <PlanText plan={plan} />}
        </>
      ) : (
        <Button block variant="primary" size="lg" icon={<PasteIcon />} shortcut="Ctrl+Shift+V" onClick={() => void pasteSchedule()}>
          {t('Paste Schedule')}
        </Button>
      )}
      <hr className="divider" />
      <WithoutTraining />
    </div>
  )
}

function TodayCard({ plan }: { plan: TrainingPlan }) {
  const app = useApp()
  return (
    <div className="today">
      <div className="today__head">
        <div className="grow">
          <div className="today__title ellipsis">{plan.title}</div>
          <div className="today__summary tabular">{summary(plan)}</div>
        </div>
        {/* The rest of what can be done with the plan, out of the way of «Начать тренировку». */}
        <Menu>
          <Tooltip content={t('More')}>
            <MenuTrigger asChild>
              <button type="button" className="icon-btn" aria-label={t('More')}>
                <MoreIcon />
              </button>
            </MenuTrigger>
          </Tooltip>
          <MenuContent align="end">
            <MenuItem icon={<ChecklistIcon />} onSelect={() => ui.set({ reviewingPlan: true })}>
              {t('Show Breakdown')}
            </MenuItem>
            <MenuItem icon={<PasteIcon />} shortcut="Ctrl+Shift+V" onSelect={() => void pasteSchedule()}>
              {t('Another schedule')}
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon={<CloseIcon />} danger onSelect={() => void call('pending.set', null)}>
              {t('Remove')}
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      <Button block variant="primary" size="lg" icon={<PlayFilledIcon />} shortcut="Ctrl+Enter" onClick={() => void startPending()}>
        {t('Start Training')}
      </Button>
      {isConfigured(app.settings) && (
        <Checkbox checked={app.settings.autoRecord} onChange={(value) => void call('settings.update', { autoRecord: value })}>
          {t('Record video')}
        </Checkbox>
      )}
    </div>
  )
}

/// «Аня/Марк · ≈ 25 мин · конец ≈ 21:13», one line: the exits are counted on the timeline under it.
function summary(plan: TrainingPlan): string {
  const parts: string[] = []
  if (plan.trainers) parts.push(plan.trainers)
  const estimated = TrainingPlan.estimatedDuration(plan)
  // Exits of several times («50мин - 1ч 30мин»): from the shortest the training may be to the longest.
  const minutes = (seconds: number) => DurationText.short(Math.round(seconds / 60) * 60)
  const shortest = minutes(TrainingPlan.estimatedShortestDuration(plan))
  parts.push(shortest !== minutes(estimated) ? `≈ ${shortest} – ${minutes(estimated)}` : `≈ ${minutes(estimated)}`)
  // The end at the longest (the timeline under it shows the range).
  parts.push(t('ends ≈ %@', formatTime(Date.now() + estimated * 1000)))
  // It breaks between the parts, never inside «конец ≈ 21:13».
  return parts.map((part) => part.replaceAll(' ', '\u00A0')).join(' · ')
}

function PlanText({ plan }: { plan: TrainingPlan }) {
  const [open, setOpen] = useTrainerTextOpen()
  const pointer = useStore((store) => store.planPointer)
  const focus = pointer && 'id' in pointer ? pointer.id : null
  const lit = useMemo(() => (pointer?.kind === 'exit' ? new Set([pointer.id]) : NONE), [pointer])
  return (
    <section className={'trainer-panel' + (open ? '' : ' trainer-panel--folded')}>
      <TrainerTextFold open={open} onChange={setOpen} />
      {open && (
        <TrainerTextView
          className="trainer-panel__text"
          plan={plan}
          lit={lit}
          dimmed={NONE}
          focusExit={focus}
          pointed={pointer?.kind === 'exit' ? null : pointer}
          onPoint={(next) => ui.set({ planPointer: next })}
        />
      )}
    </section>
  )
}

/// «Без тренировки ▾»: «Записать видео» (video alone, into the history) and «Только камера» (the picture on the whole
/// page, nothing recorded).
function WithoutTraining() {
  const app = useApp()
  const configured = isConfigured(app.settings)
  return (
    <Menu>
      <Tooltip content={t('Record video or watch the camera full-window — no schedule or log')}>
        <MenuTrigger asChild>
          <button type="button" className="btn btn--lg without-training" disabled={!configured}>
            <VideoIcon />
            {t('No Training')}
            <ChevronDownIcon />
          </button>
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="center">
        <MenuItem icon={<RecordIcon />} shortcut="Ctrl+R" onSelect={() => void call('recording.start')}>
          {t('Record Video')}
        </MenuItem>
        <MenuItem icon={<FullPictureIcon />} shortcut="Ctrl+Shift+F" onSelect={() => ui.set({ cameraOnly: true })}>
          {t('Camera Only')}
        </MenuItem>
      </MenuContent>
    </Menu>
  )
}
