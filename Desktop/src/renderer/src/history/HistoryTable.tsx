import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { coreLocale } from '@core/localization'
import {
  ClipIcon,
  CopyFileIcon,
  CopyIcon,
  DeleteIcon,
  DeleteLogIcon,
  FalseStartIcon,
  FolderIcon,
  PlayIcon,
  SortAscendingIcon,
  SortDescendingIcon,
} from '../ui/icons'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger, ProgressRing, Spinner } from '../ui/kit'
import type { PartsRecovery } from '@shared/api'
import { columnWidths, completedExits, falseStarts, keyOf, longestFellShort, longestStay, planOfLongest, type ColumnSpec, type HistoryRow, type Sort, type SortKey } from './logic'
import { dateText, falseStartsText } from './format'
import { useThumbnail } from './media'
import { recoveryTitle, useRecoveries } from './recovery'
import { useDelayed } from './useDelayed'
import { useSize } from './useSize'

interface Column extends ColumnSpec<SortKey> {
  label: string
}

/// The table's few columns (MacHistoryTable): when, what, the exits with their false starts, the longest stay. The
/// trainers, the length and the file are in the inspector.
const COLUMNS: Column[] = [
  { key: 'date', label: 'Date', min: 204, ideal: 210 },
  { key: 'title', label: 'Training', min: 118, ideal: 196 },
  { key: 'exits', label: 'Exits', min: 90, ideal: 104 },
  { key: 'longest', label: 'Longest', min: 104, ideal: 114 },
]

/// "6:36 PM" and the year of an older entry need a wider date than "Пт, 2 окт., 18:36".
function columnsFor(rows: readonly HistoryRow[]): Column[] {
  const h12 = new Intl.DateTimeFormat(coreLocale(), { hour: 'numeric' }).resolvedOptions().hourCycle === 'h12'
  const year = new Date().getFullYear()
  const extra = (h12 ? 22 : 0) + (rows.some((row) => new Date(row.date).getFullYear() !== year) ? 56 : 0)
  return extra ? COLUMNS.map((column) => (column.key === 'date' ? { ...column, min: column.min + extra, ideal: column.ideal + extra } : column)) : COLUMNS
}

/// Horizontal padding of the table (both sides) and of the rows' highlight.
const INSET = 12

export interface RowActions {
  select(row: HistoryRow): void
  /// Double click / Enter: play the video, or show the inspector for a training without one.
  activate(row: HistoryRow): void
  togglePlayback(row: HistoryRow): void
  play(row: HistoryRow): void
  reveal(row: HistoryRow): void
  copyFile(row: HistoryRow): void
  copyLog(row: HistoryRow): void
  confirmDelete(row: HistoryRow, onlyLog: boolean | null): void
}

export function HistoryTable({
  rows,
  selectedKey,
  sort,
  onSort,
  finalizing,
  scrollRequest,
  actions,
  empty,
}: {
  rows: HistoryRow[]
  selectedKey: string | null
  sort: Sort
  onSort: (key: SortKey) => void
  finalizing: ReadonlySet<string>
  scrollRequest: number
  actions: RowActions
  empty: ReactNode
}) {
  const [size, sizeRef] = useSize<HTMLDivElement>()
  const scroller = useRef<HTMLDivElement | null>(null)
  const columns = useMemo(() => columnsFor(rows), [rows])
  const template = columnWidths(columns, Math.max(0, size.width - INSET * 2)).map((width) => `${width}px`).join(' ')
  const selectedIndex = rows.findIndex((row) => keyOf(row) === selectedKey)
  const recoveries = useRecoveries()

  // Bring the selection into view when asked from outside (the chart, another page).
  useEffect(() => {
    if (scrollRequest === 0) return
    const element = scroller.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(selectedKey ?? '')}"]`)
    element?.scrollIntoView({ block: 'center' })
  }, [scrollRequest]) // eslint-disable-line react-hooks/exhaustive-deps

  const move = (index: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))]
    if (!row) return
    actions.select(row)
    requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(keyOf(row))}"]`)?.scrollIntoView({ block: 'nearest' }))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const selected = rows[selectedIndex]
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 360) / 36) - 2)
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        return move(selectedIndex < 0 ? 0 : selectedIndex + 1)
      case 'ArrowUp':
        event.preventDefault()
        return move(selectedIndex < 0 ? 0 : selectedIndex - 1)
      case 'PageDown':
        event.preventDefault()
        return move(selectedIndex + page)
      case 'PageUp':
        event.preventDefault()
        return move(selectedIndex - page)
      case 'Home':
        event.preventDefault()
        return move(0)
      case 'End':
        event.preventDefault()
        return move(rows.length - 1)
      case 'Enter':
        if (selected) {
          event.preventDefault()
          actions.activate(selected)
        }
        return
      case ' ':
        if (selected?.video) {
          event.preventDefault()
          if (!event.repeat) actions.togglePlayback(selected)
        }
        return
      case 'Delete':
        if (selected) {
          event.preventDefault()
          actions.confirmDelete(selected, null)
        }
        return
      case 'c':
      case 'C':
        // Ctrl+C on a training copies its log.
        if ((event.ctrlKey || event.metaKey) && selected?.record) {
          event.preventDefault()
          actions.copyLog(selected)
        }
        return
    }
  }

  return (
    <div
      className="htable"
      ref={(element) => {
        scroller.current = element
        sizeRef(element)
      }}
      role="grid"
      aria-rowcount={rows.length}
      aria-label={t('History')}
      tabIndex={0}
      onKeyDown={onKeyDown}
      style={{ ['--hcols' as string]: template }}
    >
      <div className="hrow hrow--header" role="row">
        {columns.map((column) => {
          const active = sort.key === column.key
          return (
            <button
              key={column.key}
              type="button"
              role="columnheader"
              tabIndex={-1}
              aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'}
              className={'hcell hcell--header' + (active ? ' hcell--sorted' : '')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSort(column.key)}
            >
              <span className="ellipsis">{t(column.label)}</span>
              {active && (sort.descending ? <SortDescendingIcon className="hsort" /> : <SortAscendingIcon className="hsort" />)}
            </button>
          )
        })}
      </div>
      {rows.length === 0
        ? empty
        : rows.map((row) => (
            <Row
              key={keyOf(row)}
              row={row}
              selected={keyOf(row) === selectedKey}
              preparing={row.video ? finalizing.has(row.video.fileName) : false}
              recovery={row.video ? recoveries.get(row.video.fileName) ?? null : null}
              actions={actions}
            />
          ))}
    </div>
  )
}

function Row({ row, selected, preparing, recovery, actions }: { row: HistoryRow; selected: boolean; preparing: boolean; recovery: PartsRecovery | null; actions: RowActions }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={'hrow' + (selected ? ' hrow--selected' : '') + (row.kind === 'clip' ? ' hrow--clip' : '')}
          role="row"
          aria-selected={selected}
          data-key={keyOf(row)}
          onMouseDown={(event) => {
            if (event.button === 0 || event.button === 2) actions.select(row)
          }}
          onDoubleClick={() => actions.activate(row)}
        >
          {COLUMNS.map((column) => (
            <div key={column.key} role="gridcell" className="hcell">
              <Cell row={row} column={column.key} preparing={preparing} recovery={recovery} />
            </div>
          ))}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <RowMenu row={row} preparing={preparing} actions={actions} />
      </ContextMenuContent>
    </ContextMenu>
  )
}

/// Context menu of a row (MacHistoryRowMenu): play, Explorer, copy the file or the log, delete.
function RowMenu({ row, preparing, actions }: { row: HistoryRow; preparing: boolean; actions: RowActions }) {
  return (
    <>
      <ContextMenuItem icon={<PlayIcon />} disabled={!row.video} onSelect={() => actions.play(row)}>
        {t('Play')}
      </ContextMenuItem>
      <ContextMenuItem icon={<FolderIcon />} onSelect={() => actions.reveal(row)}>
        {row.video ? t('Show in Explorer') : t('Show Log in Explorer')}
      </ContextMenuItem>
      {row.video && (
        <ContextMenuItem icon={<CopyFileIcon />} disabled={preparing} onSelect={() => actions.copyFile(row)}>
          {t('Copy File')}
        </ContextMenuItem>
      )}
      {row.record && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem icon={<CopyIcon />} onSelect={() => actions.copyLog(row)}>
            {t('Copy Log')}
          </ContextMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      <DeleteItems row={row} actions={actions} Item={ContextMenuItem} />
    </>
  )
}

/// Delete commands for one row (MacHistoryDeleteItems), in its menu and the toolbar's; each asks for confirmation.
export function DeleteItems({ row, actions, Item }: { row: HistoryRow; actions: RowActions; Item: ComponentType<{ icon?: ReactNode; danger?: boolean; onSelect?: () => void; children: ReactNode }> }) {
  if (row.kind === 'clip') {
    return (
      <Item icon={<DeleteIcon />} danger onSelect={() => actions.confirmDelete(row, false)}>
        {t('Delete Recording…')}
      </Item>
    )
  }
  return (
    <>
      <Item icon={<DeleteIcon />} danger onSelect={() => actions.confirmDelete(row, false)}>
        {row.video ? t('Delete Training and Video…') : t('Delete Training…')}
      </Item>
      {row.video && (
        <Item icon={<DeleteLogIcon />} onSelect={() => actions.confirmDelete(row, true)}>
          {t('Delete Log Only, Keep Video…')}
        </Item>
      )}
    </>
  )
}

function Dash() {
  return <span className="hdash">—</span>
}

function Cell({ row, column, preparing, recovery }: { row: HistoryRow; column: SortKey; preparing: boolean; recovery: PartsRecovery | null }) {
  const record = row.record
  switch (column) {
    case 'date':
      return (
        <>
          <Thumbnail row={row} preparing={preparing} recovery={recovery} />
          <span className="ellipsis tabular" title={dateText(row.date)}>
            {dateText(row.date)}
          </span>
        </>
      )
    case 'title':
      // «Восстанавливаем видео · 42 %» while a crash's parts go back into it (as the Mac's and the iPhone's rows: the
      // title with the percent was cut off in the column).
      return recovery ? (
        <span className="ellipsis tabular muted" title={t('The recording broke off in a crash. Putting it back together from its parts.')}>
          {recoveryTitle(recovery)}
        </span>
      ) : (
        <span className={'ellipsis' + (row.kind === 'clip' ? ' muted' : '')} title={row.title}>
          {row.title}
        </span>
      )
    case 'exits': {
      // «7 · ↶ 1»: the exits done — «5 из 7» only where not all were — and the false starts with them, only where
      // there were any.
      if (!record) return <Dash />
      const done = completedExits(record)
      const planned = record.plan.exits.length
      const count = falseStarts(record)
      return (
        <span className="hexits tabular">
          <span>{done < planned ? t('%lld of %lld', done, planned) : done}</span>
          {count > 0 && (
            <>
              <span className="hdash">·</span>
              <span className="hfalse" title={falseStartsText(count)}>
                <FalseStartIcon />
                {count}
              </span>
            </>
          )}
        </span>
      )
    }
    case 'longest': {
      // «2:32»; its plan quieter beside it only where the stay fell short of it, «0:50  1:00».
      if (!record) return <Dash />
      const plan = DurationText.clock(planOfLongest(record))
      return (
        <span className="hlongest tabular" title={t('plan %@', plan)}>
          <span className="hlongest__value">{DurationText.clock(longestStay(record))}</span>
          {longestFellShort(record) && <span className="hdash ellipsis">{plan}</span>}
        </span>
      )
    }
  }
}

/// Small 16:9 frame at the start of the row (MacHistoryThumbnail): a frame of the video. A training without one gets no
/// tile, only its room, so the column stays aligned and a tile always means a video.
function Thumbnail({ row, preparing, recovery }: { row: HistoryRow; preparing: boolean; recovery: PartsRecovery | null }) {
  const [onScreen, ref] = useOnScreen<HTMLSpanElement>()
  const thumbnail = useThumbnail(row.video?.fileName ?? null, onScreen && !preparing)
  const waiting = useDelayed(preparing)
  if (!row.video) return <span className="hthumb hthumb--none" aria-hidden />
  let content: ReactNode = null
  // A crash's parts going back into the video: a ring where its frame will be.
  if (recovery) content = <ProgressRing fraction={recovery.fraction} size={15} />
  else if (preparing) content = waiting ? <Spinner /> : null
  else if (thumbnail?.kind === 'image') content = <img src={thumbnail.url} alt="" draggable={false} />
  else if (thumbnail?.kind === 'video') content = <VideoHost element={thumbnail.element} />
  else if (thumbnail?.kind === 'failed') content = <ClipIcon />
  return (
    <span className="hthumb" ref={ref} title={recovery ? recoveryTitle(recovery) : row.kind === 'clip' ? t('Recording without training') : t('Training')} aria-hidden>
      {content}
    </span>
  )
}

/// Shows an already loaded <video> (paused on its frame) inside the cell.
function VideoHost({ element }: { element: HTMLVideoElement }) {
  const host = useRef<HTMLSpanElement | null>(null)
  useLayoutEffect(() => {
    const parent = host.current
    if (!parent) return
    parent.appendChild(element)
    return () => {
      if (element.parentElement === parent) parent.removeChild(element)
    }
  }, [element])
  return <span className="hthumb__host" ref={host} />
}

/// Whether the element is (nearly) on screen — only those rows read their frames.
function useOnScreen<T extends HTMLElement>(): [boolean, (element: T | null) => void] {
  const [visible, setVisible] = useState(false)
  const observer = useRef<IntersectionObserver | null>(null)
  const ref = useCallback((element: T | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!element) return
    observer.current = new IntersectionObserver((entries) => setVisible(entries.some((entry) => entry.isIntersecting)), { rootMargin: '120px 0px' })
    observer.current.observe(element)
  }, [])
  useEffect(() => () => observer.current?.disconnect(), [])
  return [visible, ref]
}
