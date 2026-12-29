import { useMemo, useState } from 'react'
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import type { TrainingRecord } from '@core/sessionLog'
import { ChevronDownIcon } from '../ui/icons'
import { Menu, MenuCheckItem, MenuContent, MenuTrigger, Tooltip } from '../ui/kit'
import { compactPeriod, linePath, longestStay, nearestIndex, progress, scale, xAxisValues, yAxis, type Period, type Progress } from './logic'
import { dayMonth } from './format'
import { pickPeriod, useHistoryUI } from './state'
import { useSize } from './useSize'

const PERIODS: { value: Period; title: string }[] = [
  { value: 'fourWeeks', title: '4 Weeks' },
  { value: 'threeMonths', title: '3 Months' },
  { value: 'all', title: 'All Time' },
]

/// Top of the page (MacHistoryProgressPanel): two numbers on the left — the longest exit and how much it grew — and
/// «Дольше всего за дверью» per training on the right: one line, the selected training's point larger, a point's words
/// under the pointer. The plans and the false starts are in the table under it.
export function ProgressPanel({ records, selectedId, onReveal }: { records: TrainingRecord[]; selectedId: string | null; onReveal: (id: string) => void }) {
  const picked = useHistoryUI((store) => store.period)
  const period = picked ?? compactPeriod(records)
  const data = useMemo(() => progress(records, period), [records, period])
  return (
    <section className="hprogress" aria-label={t('Longest Time Outside')}>
      <div className="hprogress__figures">
        {/* «Самый длинный выход», not «рекорд»: a longer exit is a fact about the dog, not a score. */}
        <Figure title={t('Longest exit')} value={data.longestEver ? DurationText.clock(longestStay(data.longestEver)) : '—'} />
        {data.gain !== null && <Figure title={gainSince(data)} value={(data.gain < 0 ? '−' : '+') + DurationText.clock(Math.abs(data.gain))} />}
      </div>
      <div className="hprogress__chart">
        <div className="hprogress__header">
          <span className="h3 ellipsis">{t('Longest Time Outside')}</span>
          <span className="spacer" />
          <PeriodMenu period={period} />
        </div>
        <Chart sessions={data.sessions} domain={data.domain} selectedId={selectedId} onReveal={onReveal} />
      </div>
    </section>
  )
}

/// What the change is counted from: «С первой тренировки» when the period reaches back to it, else the period's first
/// training, «С 6 сент.».
function gainSince(data: Progress): string {
  return data.includesFirstTraining || !data.first ? t('Since the first training') : t('Since %@', dayMonth(data.first.startedAt))
}

function Figure({ title, value }: { title: string; value: string }) {
  return (
    <div className="hfigure">
      <div className="hfigure__title">{title}</div>
      <div className="hfigure__value tabular">{value}</div>
    </div>
  )
}

function PeriodMenu({ period }: { period: Period }) {
  const [open, setOpen] = useState(false)
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip content={t('Period of the chart and the figures on the left')}>
        <MenuTrigger asChild>
          <button type="button" className="btn btn--sm hprogress__period" aria-label={t('Period')}>
            <span>{t(PERIODS.find((item) => item.value === period)!.title)}</span>
            <ChevronDownIcon />
          </button>
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="end">
        {PERIODS.map((item) => (
          <MenuCheckItem
            key={item.value}
            checked={item.value === period}
            onSelect={() => {
              pickPeriod(item.value)
              setOpen(false)
            }}
          >
            {t(item.title)}
          </MenuCheckItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

/// Room for one date under the chart («30 сент.»), px: fewer of them in a narrow window.
const DATE_WIDTH = 58
const MARGIN = { left: 44, right: 14, top: 8, bottom: 26 }

/// Longest stay per training, straight lines between them over a soft area; hover shows a point's date and value, a
/// click opens its training.
function Chart({ sessions, domain, selectedId, onReveal }: { sessions: TrainingRecord[]; domain: [number, number]; selectedId: string | null; onReveal: (id: string) => void }) {
  const [size, ref] = useSize<HTMLDivElement>()
  const [hovered, setHovered] = useState<number | null>(null)
  const width = Math.max(0, size.width)
  const height = Math.max(0, size.height)
  const axis = yAxis(sessions)
  const x = scale(domain, [MARGIN.left, width - MARGIN.right])
  const y = scale([0, axis.max], [height - MARGIN.bottom, MARGIN.top])
  const baseline = height - MARGIN.bottom
  const points = sessions.map((record) => [x(record.startedAt), y(longestStay(record))] as [number, number])
  const line = linePath(points)
  const area = points.length > 1 ? `${line}L${points[points.length - 1][0]},${baseline}L${points[0][0]},${baseline}Z` : ''
  const yTicks: number[] = []
  for (let value = 0; value <= axis.max + 0.001; value += axis.step) yTicks.push(value)
  const dates = Math.max(2, Math.min(7, Math.floor((width - MARGIN.left - MARGIN.right) / DATE_WIDTH)))
  const selectedIndex = sessions.findIndex((record) => record.id === selectedId)
  const xs = points.map((point) => point[0])
  // The sessions may have changed under a resting pointer (another period).
  const pointed = hovered !== null && hovered < sessions.length ? hovered : null

  const pointer = (event: React.MouseEvent) => {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
    return nearestIndex(xs, event.clientX - box.left)
  }

  return (
    <div
      className="hchart"
      ref={ref}
      onMouseMove={(event) => setHovered(pointer(event))}
      onMouseLeave={() => setHovered(null)}
      onClick={(event) => {
        const index = pointer(event)
        if (index !== null) onReveal(sessions[index].id)
      }}
      style={{ cursor: pointed !== null ? 'pointer' : 'default' }}
      role="img"
      aria-label={t('Chart: longest time outside per training')}
    >
      {width > 0 && height > 0 && (
        <svg width={width} height={height} className="hchart__svg">
          <defs>
            <linearGradient id="hchart-area" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--phase-outside)" stopOpacity="0.24" />
              <stop offset="1" stopColor="var(--phase-outside)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {yTicks.map((value) => (
            <g key={'y' + value}>
              <line className="hchart__grid" x1={MARGIN.left} x2={width - MARGIN.right} y1={y(value)} y2={y(value)} />
              <text className="hchart__axis" x={MARGIN.left - 8} y={y(value)} textAnchor="end" dominantBaseline="middle">
                {DurationText.clock(value)}
              </text>
            </g>
          ))}
          {xAxisValues(domain, dates).map((value) => (
            <g key={'x' + value}>
              <line className="hchart__grid hchart__grid--day" x1={x(value)} x2={x(value)} y1={MARGIN.top} y2={height - 6} />
              <text className="hchart__axis" x={x(value) + 5} y={height - 8}>
                {dayMonth(value)}
              </text>
            </g>
          ))}
          {area && <path d={area} fill="url(#hchart-area)" />}
          {points.length > 1 && <path d={line} className="hchart__line" />}
          {selectedIndex >= 0 && <line className="hchart__rule" x1={xs[selectedIndex]} x2={xs[selectedIndex]} y1={MARGIN.top} y2={baseline} />}
          {sessions.map((record, index) => (
            <circle key={record.id} cx={points[index][0]} cy={points[index][1]} r={index === selectedIndex ? 5 : index === pointed ? 4.25 : 3} className="hchart__point" />
          ))}
        </svg>
      )}
      {width > 0 && pointed !== null && (
        <span className="hchart__label tabular" style={{ left: Math.min(Math.max(xs[pointed], MARGIN.left + 40), width - 52), top: points[pointed][1] - 28 }}>
          {dayMonth(sessions[pointed].startedAt)} · {DurationText.clock(longestStay(sessions[pointed]))}
        </span>
      )}
    </div>
  )
}
