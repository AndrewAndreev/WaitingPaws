import { useMemo } from 'react'
import { t, plural } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { PlannedExit } from '@core/models'
import { SessionLogFormatter, ExitResult, TrainingRecord } from '@core/sessionLog'
import { call, callStrict, toast, useApp } from '../store'
import { formatTime } from '../model'
import { dayText, falseStartsText } from '../history/format'
import { ClipIcon, CopyFileIcon, CopyIcon, FolderIcon } from '../ui/icons'
import { Button, Dialog } from '../ui/kit'

/// After the last exit (the Mac's `MacSummarySheet`): the numbers, plan and fact of each exit as the trainer's log, the
/// video file. No chart of the same numbers, no sentence about them: the table says it. What to do next is to send it
/// to the trainer: with a video ready its copy is the main button (paste it into the messenger), else the log's.
export function SummaryDialog({ record }: { record: TrainingRecord }) {
  const app = useApp()
  const planned = record.plan.exits.length
  const falseStarts = TrainingRecord.falseStarts(record)
  const longest = Math.max(0, ...record.results.filter((result) => !result.falseStart).map((result) => ExitResult.awayDuration(result)))
  const duration = TrainingRecord.duration(record)
  const close = () => void call('state.dismissLastRecord')
  const video = record.recordingFileName
  const finalizing = video ? app.finalizing.includes(video) : false
  const sendsVideo = video !== null && !finalizing
  const copyLog = () => {
    void call('clipboard.writeText', SessionLogFormatter.text(record)).then(() => toast({ title: t('Log copied — paste it into the chat with the trainer'), kind: 'success' }))
  }
  const copyVideo = () => {
    if (!video) return
    callStrict('shell.copyFile', video).then(
      () => toast({ title: t('Video copied — paste it into a messenger or a folder'), kind: 'success' }),
      (error: Error) => toast({ title: error.message, kind: 'danger' }),
    )
  }
  const minutes = DurationText.short(Math.max(60, Math.round(duration / 60) * 60))
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={t('Training Complete')}
      description={`${dayText(record.startedAt)} · ${formatTime(record.startedAt)}–${formatTime(record.finishedAt)} · ${minutes}`}
      width={600}
      footer={
        <>
          <span className="spacer" />
          <Button onClick={close}>{t('Done')}</Button>
          <Button variant={sendsVideo ? 'default' : 'primary'} autoFocus={!sendsVideo} icon={<CopyIcon />} onClick={copyLog}>
            {t('Copy Log for the Trainer')}
          </Button>
          {sendsVideo && (
            <Button variant="primary" autoFocus icon={<CopyFileIcon />} onClick={copyVideo}>
              {t('Copy Video for the Trainer')}
            </Button>
          )}
        </>
      }
    >
      <div className="col" style={{ gap: 16 }}>
        <div className="summary-stats">
          <SummaryStat value={t('%lld of %lld', TrainingRecord.completedExits(record), planned)} label={plural(planned, ['exit', 'exits'], ['выхода', 'выходов', 'выходов'])} />
          {longest > 0 && <SummaryStat value={DurationText.clock(longest)} label={t('longest')} />}
          {/* Only when there were any; the word agrees with the number. */}
          {falseStarts > 0 && <SummaryStat value={String(falseStarts)} label={falseStartsText(falseStarts).replace(/^\S+\s/, '')} warn />}
        </div>
        <LogTable record={record} />
        {video && (
          <div className="row file-row">
            <ClipIcon style={{ color: 'var(--text-secondary)' }} />
            <div className="grow">
              <div className="ellipsis">{video}</div>
              <div className="faint" style={{ fontSize: 12 }}>
                {DurationText.clock(duration)}
                {finalizing ? ' · ' + t('preparing…') : ''}
              </div>
            </div>
            <Button size="sm" icon={<FolderIcon />} onClick={() => void call('shell.showItem', 'recording', video)}>
              {t('Show in Explorer')}
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  )
}

function SummaryStat({ value, label, warn }: { value: string; label: string; warn?: boolean }) {
  return (
    <div className="summary-stat">
      <div className="summary-stat__value tabular" style={warn ? { color: 'var(--warning)' } : undefined}>
        {value}
      </div>
      <div className="summary-stat__label">{label}</div>
    </div>
  )
}

/// Plan and fact of each attempt in columns, a repeat named as one, a false start in orange; and while anything was
/// marked from behind the door, what and when («легла на 0:12»). A long training scrolls inside its box.
function LogTable({ record }: { record: TrainingRecord }) {
  const marks = useMemo(() => record.results.map((result) => SessionLogFormatter.observations(result, record)), [record])
  const hasMarks = marks.some((items) => items.length > 0)
  const notes = record.events.filter((event) => event.kind === 'note' && !event.observed && event.detail)
  return (
    <div className="log-table-box selectable">
      <table className="log-table tabular">
        <thead>
          <tr>
            <th>{t('Exit')}</th>
            <th className="is-number">{t('Plan')}</th>
            <th className="is-number">{t('Actual')}</th>
            {hasMarks && <th>{t('Marked')}</th>}
          </tr>
        </thead>
        <tbody>
          {record.results.map((result, index) => (
            <tr key={result.id} title={rowTitle(result)}>
              <td>
                {t('Exit %lld', result.number)}
                {result.attempt > 1 && <span className="is-false-start"> · {t('attempt %lld', result.attempt)}</span>}
                {result.falseStart && <span className="is-false-start"> {t('false start')}</span>}
              </td>
              <td className="is-number is-plan">{result.isOpen ? '—' : ExitResult.plannedClock(result)}</td>
              <td className={'is-number is-fact' + (result.falseStart ? ' is-false-start' : '')}>{result.leftAt === null ? '—' : DurationText.clock(ExitResult.awayDuration(result))}</td>
              {hasMarks && <td className="is-plan">{marks[index].map((mark) => mark.replaceAll(' ', '\u00A0')).join(' · ')}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {notes.map((note) => (
        <p key={note.id} className="log-table__note">
          <span>{note.exitNumber === null ? formatTime(note.time) : t('%@, exit %lld', formatTime(note.time), note.exitNumber)}</span> {note.detail}
        </p>
      ))}
    </div>
  )
}

/// "план 2:00 или до вставания, за дверью 2:02": what the columns leave out.
function rowTitle(result: ExitResult): string {
  let plan = result.isOpen ? PlannedExit.openText() : ExitResult.plannedClock(result)
  if (result.untilStanding) plan += ' ' + PlannedExit.untilStandingText()
  return `${t('plan %@', plan)}, ${SessionLogFormatter.outcome(result)}`
}
