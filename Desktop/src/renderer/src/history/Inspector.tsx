import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { ExitResult, SessionLogFormatter, type TrainingRecord } from '@core/sessionLog'
import { call, ui, useStore } from '../store'
import { formatTime } from '../model'
import { formatBytes } from '../format'
import { ChevronDownIcon, CopyFileIcon, FalseStartIcon, FolderIcon, InspectorIcon, PlayFilledIcon } from '../ui/icons'
import { Button, Spinner, Tooltip } from '../ui/kit'
import {
  breakIsOff,
  exitMarks,
  exitOffset,
  freeNotes,
  recordDuration,
  recordingStart,
  stripMarks,
  stripSegments,
  stripTicks,
  type ClipFile,
  type HistoryRow,
} from './logic'
import { whenText } from './format'
import { useMedia, videoURL } from './media'
import { recoveryTitle, remainingText } from './recovery'
import { recordingReport } from './report'
import { ProgressBar } from '../shell/UpdateButton'
import type { PartsRecovery } from '@shared/api'
import { historyUI, player, useHistoryUI, usePlayer } from './state'
import type { RowActions } from './HistoryTable'
import { useDelayed } from './useDelayed'
import { useSize } from './useSize'

/// Details pane of the selected row (MacHistoryInspector): the video, when there is one, with the exit strip, the title
/// with when, how long and who, the per-exit log, the file. Deleting is the toolbar's, the row's menu and the Delete
/// key: one place, not a button here too. `recovery`: the video is being put back together from the parts a crash left
/// (`AppBackend.recoverLeftoverParts`); `recoveredParts`: it was, from that many.
export function Inspector({
  row,
  clips,
  preparing,
  recovery,
  recoveredParts,
  actions,
  onSelectClip,
}: {
  row: HistoryRow | null
  clips: readonly ClipFile[]
  preparing: boolean
  recovery: PartsRecovery | null
  recoveredParts: number | null
  actions: RowActions
  onSelectClip: (fileName: string) => void
}) {
  if (!row) {
    return (
      <div className="empty-state hinspector__empty">
        <InspectorIcon style={{ width: 32, height: 32 }} />
        <div className="empty-state__title">{t('Nothing Selected')}</div>
      </div>
    )
  }
  const record = row.record
  return (
    <div className="hinspector__content">
      <div className="hinspector__top">
        {/* Without a video, nothing in its place: the row's missing thumbnail says it. */}
        {row.video && <VideoPlayer fileName={row.video.fileName} exists={row.video.exists} preparing={preparing} recovery={recovery} />}
        {record && <Strip row={row} record={record} />}
        {/* «Тренировка на пятницу · Аня / Марк», «Пт, 2 окт. · 18:36–19:04 · 28 мин»: the trainers and the length are
            what the table leaves out. */}
        <div className="hinspector__heading selectable">
          <div className="hinspector__line" title={row.trainers ? `${row.title} · ${row.trainers}` : row.title}>
            <span className="hinspector__title">{row.title}</span>
            {row.trainers && <span className="hinspector__trainers muted">{' · ' + row.trainers}</span>}
          </div>
          <div className="hinspector__when muted tabular">{whenText(row)}</div>
        </div>
      </div>
      {record && (
        <Section id="log" title={t('Log')}>
          <ExitLog row={row} record={record} />
        </Section>
      )}
      {row.video && (
        <Section id="video" title={t('Video')}>
          <VideoInfoSection row={row} clips={clips} preparing={preparing} recovery={recovery} recoveredParts={recoveredParts} actions={actions} onSelectClip={onSelectClip} />
        </Section>
      )}
    </div>
  )
}

// MARK: - Video

/// Recordings are finalized once after stopping (or on first open, for older ones): the player waits for that and
/// loads the new file when it is done.
const finalizeChecked = new Set<string>()

function VideoPlayer({ fileName, exists, preparing, recovery }: { fileName: string; exists: boolean | null; preparing: boolean; recovery: PartsRecovery | null }) {
  const element = useRef<HTMLVideoElement | null>(null)
  const version = useMedia((store) => store.generations[fileName] ?? 0)
  const [checked, setChecked] = useState(() => finalizeChecked.has(fileName))
  const [failed, setFailed] = useState(false)
  const loaded = usePlayer((state) => state.loaded === fileName)
  const seekRequest = useStore((store) => store.historySeek)

  // Once the file is known to be there and is not being joined or finalized: finalize it if it never was (cheap
  // when it was).
  useEffect(() => {
    if (finalizeChecked.has(fileName)) {
      setChecked(true)
      return
    }
    setChecked(false)
    if (exists !== true || preparing) return
    let cancelled = false
    void call('history.finalize', fileName).finally(() => {
      finalizeChecked.add(fileName)
      if (!cancelled) setChecked(true)
    })
    return () => {
      cancelled = true
    }
  }, [fileName, exists, preparing])

  useEffect(() => setFailed(false), [fileName, version])

  // Seek requests from elsewhere (`historySeek`), once the file is ready; each is used once.
  useEffect(() => {
    if (!seekRequest || !loaded) return
    player.seek(seekRequest.time)
    ui.set({ historySeek: null })
  }, [seekRequest?.token, loaded]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => usePlayer.setState({ element: null, loaded: null, time: 0, playing: false }), [])

  // A new element (another file, or the same one rewritten) is not loaded until it says so.
  const attach = useCallback((node: HTMLVideoElement | null) => {
    element.current = node
    if (node) usePlayer.setState({ element: node, loaded: null, time: 0, playing: false })
  }, [])

  const ready = checked && !preparing
  const src = ready ? videoURL(fileName, version) : undefined
  const waiting = useDelayed(!ready || (!loaded && !failed))
  return (
    <div className="hplayer">
      {src && (
        <video
          key={src}
          ref={attach}
          className="hplayer__video"
          src={src}
          controls
          preload="metadata"
          controlsList="nodownload noremoteplayback"
          disablePictureInPicture
          onLoadedMetadata={(event) => {
            usePlayer.setState({ element: event.currentTarget, loaded: fileName, time: event.currentTarget.currentTime })
            if (usePlayer.getState().playWhenLoaded === fileName) player.play(fileName)
          }}
          onTimeUpdate={(event) => usePlayer.setState({ time: event.currentTarget.currentTime })}
          onSeeking={(event) => usePlayer.setState({ time: event.currentTarget.currentTime })}
          onPlay={() => usePlayer.setState({ playing: true })}
          onPause={() => usePlayer.setState({ playing: false })}
          onEnded={() => usePlayer.setState({ playing: false })}
          onError={() => setFailed(true)}
        />
      )}
      {recovery ? (
        // «Восстанавливаем видео · 42 %» with a bar and «ещё ≈ 1 мин», as the Mac's `PreparationPoster`.
        <div className="hplayer__status hplayer__status--progress">
          <span className="tabular">{recoveryTitle(recovery)}</span>
          {recovery.fraction > 0 && <ProgressBar value={recovery.fraction * 100} />}
          {remainingText(recovery) && <span className="hplayer__remaining tabular">{remainingText(recovery)}</span>}
        </div>
      ) : (waiting || failed) && (
        <div className="hplayer__status">
          {failed ? (
            <span>{t('Couldn’t open the video')}</span>
          ) : (
            <>
              <Spinner />
              <span>{preparing ? t('Preparing video…') : t('Opening video…')}</span>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// MARK: - Exit strip

/// The training laid along its recording (MacHistoryExitStrip): walks to the door, time behind it (numbered), false
/// starts, breaks, and what the owner marked from behind the door as dots on it. The bar follows the video; a click or
/// drag seeks, a click on a dot goes to that moment.
function Strip({ row, record }: { row: HistoryRow; record: TrainingRecord }) {
  const video = row.video
  const loaded = usePlayer((state) => (video ? state.loaded === video.fileName : false))
  const time = usePlayer((state) => state.time)
  const [size, ref] = useSize<HTMLDivElement>()
  const base = video ? recordingStart(record) : record.startedAt
  const total = video ? video.duration ?? (record.finishedAt - base) / 1000 : recordDuration(record)
  const segments = stripSegments(record, base, total)
  const marks = stripMarks(record, base, total)
  const width = size.width
  const x = (offset: number) => width * Math.min(1, Math.max(0, offset / Math.max(1, total)))
  const ticks = stripTicks(base, total, width)
  const canSeek = loaded

  const seekTo = (event: PointerEvent<HTMLDivElement>) => {
    if (!canSeek || width <= 0) return
    const box = event.currentTarget.getBoundingClientRect()
    player.seek(total * Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)))
  }

  return (
    <div className="hstrip" ref={ref} aria-label={t('Exits over time')}>
      <div className="hstrip__markers">
        {width > 0 &&
          segments
            .filter((segment) => segment.kind === 'away' || segment.kind === 'falseStart')
            .map((segment) => (
              <span
                key={segment.id}
                className={'hstrip__marker' + (segment.kind === 'falseStart' ? ' hstrip__marker--false' : '')}
                style={{ left: Math.min(Math.max(7, x((segment.start + segment.end) / 2)), width - 7) }}
                title={segment.kind === 'falseStart' ? t('Exit %lld: false start', segment.exit) : t('Exit %lld', segment.exit)}
              >
                {segment.kind === 'falseStart' ? <FalseStartIcon /> : segment.exit}
              </span>
            ))}
      </div>
      <div
        className={'hstrip__track' + (canSeek ? ' hstrip__track--seekable' : '')}
        onPointerDown={(event) => {
          if (!canSeek) return
          event.currentTarget.setPointerCapture(event.pointerId)
          seekTo(event)
        }}
        onPointerMove={(event) => {
          if (event.buttons & 1 && event.currentTarget.hasPointerCapture(event.pointerId)) seekTo(event)
        }}
      >
        <div className="hstrip__rail">
          {width > 0 &&
            segments.map((segment) => (
              <span
                key={segment.id}
                className={'hstrip__seg hstrip__seg--' + segment.kind}
                style={{ left: x(segment.start), width: Math.max(segment.kind === 'rest' ? 1 : 2.5, x(segment.end) - x(segment.start)) }}
              />
            ))}
        </div>
        {width > 0 &&
          marks.map((mark) => (
            <Tooltip key={mark.id} content={`${exitName(mark.exit, mark.attempt)} · ${mark.text}`} side="top">
              <span
                className={'hstrip__mark hstrip__mark--' + mark.tone}
                style={{ left: Math.min(Math.max(4.5, x(mark.offset)), width - 4.5) }}
                onPointerDown={(event) => {
                  event.stopPropagation()
                  if (canSeek) player.seek(mark.offset)
                }}
              />
            </Tooltip>
          ))}
        {canSeek && width > 0 && <span className="hstrip__playhead" style={{ left: x(time) }} />}
      </div>
      <div className="hstrip__ticks">
        {ticks.map((offset) => (
          <span key={offset} className="hstrip__tick tabular" style={{ left: Math.min(Math.max(14, x(offset)), width - 14) }}>
            {formatTime(base + offset * 1000)}
          </span>
        ))}
      </div>
    </div>
  )
}

/// «Выход 3», «Выход 7, попытка 2».
function exitName(number: number, attempt: number): string {
  return attempt > 1 ? t('Exit %lld, attempt %lld', number, attempt) : t('Exit %lld', number)
}

// MARK: - Sections

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const collapsed = useHistoryUI((store) => store.collapsed.includes(id))
  return (
    <section className="hsection">
      <button
        type="button"
        className="hsection__header"
        aria-expanded={!collapsed}
        aria-label={collapsed ? t('Expand “%@”', title) : t('Collapse “%@”', title)}
        onClick={() => {
          const list = historyUI.get().collapsed
          historyUI.set({ collapsed: collapsed ? list.filter((item) => item !== id) : [...list, id] })
        }}
      >
        <span className="hsection__title">{title}</span>
        <ChevronDownIcon className={'hsection__chevron' + (collapsed ? ' hsection__chevron--collapsed' : '')} />
      </button>
      {!collapsed && <div className="hsection__body">{children}</div>}
    </section>
  )
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className="tabular selectable">{value}</dd>
    </>
  )
}

/// Planned vs actual, one row per attempt (MacHistoryExitLog), with what the owner marked from behind the door under it;
/// with a video a click jumps to that exit. Copying is the toolbar's, the row's menu and Ctrl+Shift+C.
function ExitLog({ row, record }: { row: HistoryRow; record: TrainingRecord }) {
  const loaded = usePlayer((state) => (row.video ? state.loaded === row.video.fileName : false))
  const notes = freeNotes(record)
  return (
    <>
      {/* Exits of several times print «50:00–1:30:00»: a wider plan column. */}
      <div className={'hlog' + (record.results.some((result) => result.plannedMarks.length > 0) ? ' hlog--ranges' : '')} role="table" aria-label={t('Log')}>
        <div className="hlog__header" role="row">
          <span role="columnheader">№</span>
          <span role="columnheader" className="hlog__num">
            {t('Plan')}
          </span>
          <span role="columnheader" className="hlog__num">
            {t('Actual')}
          </span>
          <span role="columnheader" className="hlog__num">
            {t('Break')}
          </span>
        </div>
        {record.results.map((result, index) => (
          <ExitLine key={result.id} record={record} result={result} isLast={index === record.results.length - 1} canJump={loaded} />
        ))}
      </div>
      {notes.length > 0 && (
        <div className="hnotes">
          {notes.map((note) => {
            const time = formatTime(note.time)
            return (
              <div key={note.id} className="selectable">
                <span className="muted">{note.exitNumber !== null ? t('%@, exit %lld', time, note.exitNumber) : time}</span> {note.detail}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}

function ExitLine({ record, result, isLast, canJump }: { record: TrainingRecord; result: ExitResult; isLast: boolean; canJump: boolean }) {
  const rest = isLast ? null : result.actualBreak
  const marks = exitMarks(record, result).map((mark) => mark.text)
  const parts = [exitName(result.number, result.attempt), SessionLogFormatter.outcome(result)]
  if (!isLast) parts.push(t('break %@', DurationText.short(result.plannedBreak)))
  parts.push(...marks)
  if (result.untilStanding) parts.push(t('* plan: or until the dog stands'))
  const help = parts.join(', ')
  return (
    <Tooltip content={canJump ? t('%@. Click to jump to this exit in the video.', help) : help} side="left">
      <div
        role="row"
        className={'hlog__line' + (canJump ? ' hlog__line--jump' : '')}
        onClick={() => {
          if (canJump) player.seek(exitOffset(record, result))
        }}
      >
        <div className="hlog__row">
          {/* The interrupted attempt «7 ↶» in orange with its orange time, the repeat a plain «7». */}
          <span className={result.falseStart ? 'hlog__number hlog__orange' : 'hlog__number muted'}>
            {result.number}
            {result.falseStart && <FalseStartIcon />}
          </span>
          <span className="hlog__num muted">{result.isOpen ? t('extra') : ExitResult.plannedClock(result) + (result.untilStanding ? '*' : '')}</span>
          <span className={'hlog__num hlog__actual' + (result.falseStart ? ' hlog__orange' : '')}>{result.leftAt === null ? '—' : DurationText.clock(ExitResult.awayDuration(result))}</span>
          {/* The break as it was; orange where it was off its plan (the plan in the tooltip). */}
          <span className={'hlog__num' + (rest === null ? ' faint' : breakIsOff(result) ? ' hlog__orange' : '')}>{rest === null ? '—' : DurationText.clock(rest)}</span>
          <span className="hlog__jump">{canJump && <PlayFilledIcon />}</span>
        </div>
        {/* Under the plan and fact, past the number column: the why behind an early return. No-break spaces, so that a
            wrapping list never splits a mark. */}
        {marks.length > 0 && <div className="hlog__marks">{marks.map((mark) => mark.replaceAll(' ', '\u00A0')).join(' · ')}</div>}
      </div>
    </Tooltip>
  )
}

function VideoInfoSection({
  row,
  clips,
  preparing,
  recovery,
  recoveredParts,
  actions,
  onSelectClip,
}: {
  row: HistoryRow
  clips: readonly ClipFile[]
  preparing: boolean
  recovery: PartsRecovery | null
  recoveredParts: number | null
  actions: RowActions
  onSelectClip: (fileName: string) => void
}) {
  const delayed = useDelayed(preparing)
  const video = row.video
  if (!video) return null
  const report = row.record ? recordingReport(row.record, clips) : null
  return (
    <div className="col" style={{ gap: 10 }}>
      <dl className="hfacts">
        <Fact label={t('File')} value={<span className="hfacts__file" title={video.fileName}>{video.fileName}</span>} />
        <Fact label={t('Length')} value={video.duration !== null ? DurationText.clock(video.duration) : '—'} />
        <Fact label={t('Size')} value={video.bytes ? formatBytes(video.bytes) : '—'} />
        {/* Put back together from the parts a crash left (while that runs, the line under the buttons says so). */}
        {!recovery && recoveredParts !== null && <Fact label={t('Parts')} value={t('%lld, recovered after a crash', recoveredParts)} />}
        {/* «Запись шла всю тренировку», or how much of the training this video holds, with the way to the part before a
            break (a recording of its own). */}
        {report && (
          <Fact
            label={t('Record')}
            value={
              <>
                <div>{report.text}</div>
                {report.detail && <div className="muted">{report.detail}</div>}
                {report.earlierParts.map((part) => (
                  <Button key={part.fileName} variant="link" className="hfacts__link" onClick={() => onSelectClip(part.fileName)}>
                    {part.title}
                  </Button>
                ))}
              </>
            }
          />
        )}
      </dl>
      <div className="hvideo-actions">
        <Tooltip content={t('Show the video in Explorer')}>
          <Button size="sm" icon={<FolderIcon />} onClick={() => actions.reveal(row)}>
            {t('Show in Explorer|short')}
          </Button>
        </Tooltip>
        <Tooltip content={t('The file goes to the clipboard — paste it into a messenger or a folder')}>
          <Button size="sm" icon={<CopyFileIcon />} disabled={preparing} onClick={() => actions.copyFile(row)}>
            {t('Copy File')}
          </Button>
        </Tooltip>
      </div>
      {recovery ? (
        <div className="muted" style={{ fontSize: 13 }}>
          {t('The recording broke off in a crash. Putting it back together from its parts.')}
        </div>
      ) : delayed && (
        <div className="row muted" style={{ fontSize: 13 }}>
          <Spinner />
          {t('Preparing the video for sharing…')}
        </div>
      )}
    </div>
  )
}
