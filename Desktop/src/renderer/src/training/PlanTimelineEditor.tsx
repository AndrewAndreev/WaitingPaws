import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { PlannedExit, TrainingPlan } from '@core/models'
import { PlanParser } from '@core/planParser'
import { ui } from '../store'
import { BreakFilledIcon, FinishLineIcon, RevertIcon, StandIcon, ZoomInIcon, ZoomOutIcon } from '../ui/icons'
import { Button, ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger, Tooltip } from '../ui/kit'
import { PlanFormat, updateExit } from '../plan/planEdit'
import {
  Timeline,
  blockChanged,
  blockEnd,
  blockHelp,
  blockPointer,
  blockValue,
  differs,
  edgeKey,
  isPointed,
  planBlocks,
  revertedToOriginal,
  sameEdge,
  withBlockValue,
  withOriginalBlock,
  type BlockEdge,
  type PlanBlock,
} from '../plan/timelineGeometry'
import { linesOfPointer, planTextLink, type PlanPointer } from '../plan/trainerText'
import { usePendingPlan } from '../plan/usePendingPlan'
import '../styles/plan.css'

/// The waiting plan on the timeline under the camera before the start (port of `MacPlanTimelineEditor`): pink exits,
/// blue breaks, a ruler with time from the start; only the plan's lane — «Факт» and «Запись» start with the training.
/// Edited with the mouse: the resize pointer and a grip on an edge say it can be dragged — the right edge of an exit or
/// a break (by the second, Shift — 5 s grid; everything after it moves, a changed break becomes the exit's own break);
/// right click for «Как у тренера», «Как у всех». Zoom with Ctrl+wheel (or a touchpad pinch), Ctrl+−/Ctrl+=/Ctrl+0 or
/// the buttons; scroll sideways with the wheel when zoomed in, or click/drag the overview strip. A block under the
/// pointer lights its lines in the trainer's text on the panel (`onPoint`; its tip quotes them); a line under the
/// pointer there (`pointer`) lights its block.

interface EdgeDrag {
  edge: BlockEdge
  startValue: number
  /// Axis span and scale frozen for the drag, so the edge stays under the pointer while the plan grows.
  span: number
  pps: number
}

const TITLE_WIDTH = 86

const PLAN_TOP = 30

function laneLayout(height: number) {
  const planHeight = height < 110 ? 40 : 46
  return { planHeight, bottom: PLAN_TOP + planHeight }
}

export function PlanTimelineEditor({
  pointer = null,
  onPoint,
}: {
  /// What the pointer is over, here or in the trainer's text.
  pointer?: PlanPointer | null
  onPoint?: (pointer: PlanPointer | null) => void
} = {}) {
  const { plan, original, setPlan } = usePendingPlan()
  const [zoom, setZoom] = useState(1)
  const [drag, setDrag] = useState<EdgeDrag | null>(null)
  const [keyboardEdge, setKeyboardEdge] = useState<BlockEdge | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [offset, setOffset] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pendingScroll = useRef<number | null>(null)

  const total = plan ? TrainingPlan.estimatedDuration(plan) : 0
  const span = drag?.span ?? (plan ? Timeline.fitSpan(plan, original) : 60)
  const viewport = size.width
  const pps = drag?.pps ?? Timeline.pointsPerSecond(viewport, span, zoom)
  const full = Timeline.contentWidth(viewport, span, total, pps)

  // The latest values for listeners (wheel, keys) that outlive a render.
  const latest = useRef({ zoom, offset, viewport, span, total, dragging: false })
  latest.current = { zoom, offset, viewport, span, total, dragging: drag !== null }

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }))
    observer.observe(element)
    setSize({ width: element.clientWidth, height: element.clientHeight })
    return () => observer.disconnect()
  }, [plan === null || plan.exits.length === 0])

  /// Changes the zoom keeping the moment under `anchor` (x in the visible area) where it was.
  const applyZoom = (value: number, anchor?: number) => {
    const state = latest.current
    if (state.viewport <= 0 || state.dragging) return
    const next = Timeline.clampZoom(value)
    const at = anchor ?? state.viewport / 2
    const time = Timeline.timeAt(state.offset, at, Timeline.pointsPerSecond(state.viewport, state.span, state.zoom))
    const nextPps = Timeline.pointsPerSecond(state.viewport, state.span, next)
    const x = Timeline.anchoredOffset(time, at, nextPps, Timeline.contentWidth(state.viewport, state.span, state.total, nextPps), state.viewport)
    latest.current = { ...state, zoom: next, offset: x }
    pendingScroll.current = x
    setZoom(next)
    setOffset(x)
  }
  const applyZoomRef = useRef(applyZoom)
  applyZoomRef.current = applyZoom

  useLayoutEffect(() => {
    if (pendingScroll.current === null || !scrollRef.current) return
    scrollRef.current.scrollLeft = pendingScroll.current
    pendingScroll.current = null
  }, [zoom])

  // Ctrl+wheel (and a touchpad pinch, which Chromium reports as one) zooms around the pointer; the plain wheel
  // scrolls sideways when zoomed in.
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) {
        event.preventDefault()
        const box = element.getBoundingClientRect()
        const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
        applyZoomRef.current(latest.current.zoom * Math.exp(-delta * 0.0025), event.clientX - box.left)
      } else if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && element.scrollWidth > element.clientWidth + 1) {
        event.preventDefault()
        element.scrollLeft += event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
      }
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [plan === null || plan.exits.length === 0])

  // Ctrl+− / Ctrl+= / Ctrl+0 on the training page (not in text fields or over a dialog).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      if (document.querySelector('[role="dialog"]') || ui.get().route !== 'training') return
      const state = latest.current
      if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        applyZoomRef.current(Timeline.steppedZoom(state.zoom, -1))
      } else if (event.key === '=' || event.key === '+') {
        event.preventDefault()
        applyZoomRef.current(Timeline.steppedZoom(state.zoom, 1))
      } else if (event.key === '0') {
        event.preventDefault()
        applyZoomRef.current(1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const link = useMemo(() => (plan ? planTextLink(plan) : null), [plan])
  if (!plan || !link) return null
  const blocks = planBlocks(plan, original)
  const lanes = laneLayout(size.height)
  const zoomed = zoom > 1.001
  const changed = original !== null && differs(plan, original)
  const active = drag?.edge ?? keyboardEdge
  const activeBlock = active ? blocks.find((block) => sameEdge(block.edge, active)) ?? null : null
  /// The trainer's words a block came from: the exit's line and those under it, its own break's, «Все перерывы…».
  const words = (block: PlanBlock) => {
    const ids = linesOfPointer(link, blockPointer(block))
    return link.lines.filter((line) => ids.has(line.id)).map((line) => PlanParser.stripDecorations(line.text))
  }

  const startResize = (event: ReactPointerEvent, block: PlanBlock) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    setKeyboardEdge(null)
    const frozen: EdgeDrag = { edge: block.edge, startValue: block.duration, span, pps }
    // The marks the exit had when the drag began: an edge dragged back over a mark brings it back.
    const startMarks = block.edge.kind === 'exit' ? plan.exits[block.edge.index]?.marks : undefined
    const startX = event.clientX
    setDrag(frozen)
    document.body.classList.add('is-resizing-columns')
    const move = (moveEvent: PointerEvent) => {
      // By the second; with Shift the 5 s grid (as on the live timeline).
      const value = Timeline.resized(frozen.startValue, moveEvent.clientX - startX, frozen.pps, frozen.edge.kind, moveEvent.shiftKey ? Timeline.snap : 1)
      setPlan((current) => (blockValue(current, frozen.edge) === value ? current : withBlockValue(current, original, frozen.edge, value, startMarks)))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      document.body.classList.remove('is-resizing-columns')
      setDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const nudge = (event: ReactKeyboardEvent, block: PlanBlock) => {
    const direction = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 0
    if (!direction) return
    event.preventDefault()
    event.stopPropagation()
    setKeyboardEdge(block.edge)
    setPlan((current) => withBlockValue(current, original, block.edge, Timeline.nudged(blockValue(current, block.edge), direction, block.edge.kind)))
  }

  const scrollTo = (x: number) => {
    const element = scrollRef.current
    if (!element) return
    element.scrollLeft = Math.min(Math.max(0, x), Math.max(0, element.scrollWidth - element.clientWidth))
  }

  return (
    <div className="timeline pte">
      <div className="timeline__header pte__header">
        {/* «План» alone: its length is the card's «≈ 25 мин» and the flag at the plan's end. */}
        <span className="h3">{t('Plan')}</span>
        {original && changed && (
          <>
            <span className="badge badge--accent tabular">
              {total === TrainingPlan.estimatedDuration(original) ? t('changed') : PlanFormat.signed(total - TrainingPlan.estimatedDuration(original))}
            </span>
            <Tooltip content={t('Restore the exits and breaks from the trainer’s text: %@', PlanFormat.approx(TrainingPlan.estimatedDuration(original)))}>
              <Button size="sm" icon={<RevertIcon />} onClick={() => setPlan((current) => revertedToOriginal(current, original))}>
                {t('As the Trainer Wrote')}
              </Button>
            </Tooltip>
          </>
        )}
        <span className="spacer" />
        {plan.exits.length > 0 && (
          <>
            <span className="muted tabular pte__zoom">{Math.round(zoom * 100)}%</span>
            <div className="row" style={{ gap: 2 }}>
              <Tooltip content={t('Zoom out (Ctrl+−, Ctrl+mouse wheel)')}>
                <Button variant="subtle" size="sm" iconOnly className="pte__zoom-button" icon={<ZoomOutIcon />} aria-label={t('Zoom Out')} disabled={!zoomed} onClick={() => applyZoom(Timeline.steppedZoom(zoom, -1))} />
              </Tooltip>
              <Tooltip content={t('Zoom in (Ctrl+=, Ctrl+mouse wheel)')}>
                <Button variant="subtle" size="sm" iconOnly className="pte__zoom-button" icon={<ZoomInIcon />} aria-label={t('Zoom In')} disabled={zoom >= Timeline.maxZoom - 0.001} onClick={() => applyZoom(Timeline.steppedZoom(zoom, 1))} />
              </Tooltip>
            </div>
            <Tooltip content={t('Fit the whole training') + ' (Ctrl+0)'}>
              <Button size="sm" disabled={!zoomed} onClick={() => applyZoom(1)}>
                {t('Fit')}
              </Button>
            </Tooltip>
          </>
        )}
      </div>
      {plan.exits.length === 0 ? (
        <div className="empty-state" style={{ flex: 1 }}>
          {t('No Exits in the Schedule')}
        </div>
      ) : (
        <div className="pte__body">
          <div className="pte__titles" style={{ width: TITLE_WIDTH }}>
            <span className="pte__title" style={{ top: PLAN_TOP, height: lanes.planHeight }}>
              {t('Plan')}
            </span>
          </div>
          <div className="pte__main">
            <div className={'pte__scroll' + (zoomed ? '' : ' pte__scroll--fit')} ref={scrollRef} onScroll={(event) => setOffset(event.currentTarget.scrollLeft)}>
              {viewport > 0 && (
                <div className={'pte__content' + (drag ? ' is-dragging' : '')} style={{ width: full }}>
                  <Ruler pps={pps} total={total} width={full} height={size.height} bottom={lanes.bottom} />
                  {blocks.map((block) => (
                    <Block
                      key={edgeKey(block.edge)}
                      block={block}
                      pps={pps}
                      height={lanes.planHeight}
                      active={sameEdge(active, block.edge)}
                      lit={sameEdge(active, block.edge) || (!drag && hovered === edgeKey(block.edge))}
                      pointed={isPointed(block, pointer)}
                      help={drag ? null : [blockHelp(block), ...words(block)].join('\n')}
                      onPoint={onPoint && ((inside) => onPoint(inside ? blockPointer(block) : null))}
                      plan={plan}
                      onRevert={() => setPlan((current) => withOriginalBlock(current, original, block.edge))}
                      onCommonBreak={() => setPlan((current) => updateExit(current, current.exits[block.edge.index].id, { breakAfter: null }))}
                    />
                  ))}
                  {blocks.map((block) => (
                    <div
                      key={edgeKey(block.edge)}
                      className={'pte-handle' + (sameEdge(active, block.edge) ? ' is-active' : '')}
                      style={{ left: Timeline.inset + blockEnd(block) * pps - 7, top: PLAN_TOP, height: lanes.planHeight }}
                      role="slider"
                      tabIndex={0}
                      aria-label={blockHelp(block)}
                      aria-valuenow={block.duration}
                      aria-valuemin={0}
                      aria-valuemax={Timeline.maxDuration}
                      aria-valuetext={DurationText.short(block.duration)}
                      onPointerDown={(event) => startResize(event, block)}
                      onPointerEnter={() => setHovered(edgeKey(block.edge))}
                      onPointerLeave={() => setHovered((current) => (current === edgeKey(block.edge) ? null : current))}
                      onKeyDown={(event) => nudge(event, block)}
                      onBlur={() => setKeyboardEdge(null)}
                    >
                      <span className="pte-handle__grip">
                        <i />
                        <i />
                        <i />
                      </span>
                    </div>
                  ))}
                  {activeBlock && <EditGuide block={activeBlock} pps={pps} full={full} bottom={lanes.bottom} reference={activeBlock.original ?? (drag && sameEdge(drag.edge, activeBlock.edge) ? drag.startValue : null)} />}
                </div>
              )}
            </div>
            {/* Zoomed in: the whole plan in miniature. At 100 % nothing: the blocks say what they are. */}
            <div className="pte__footer">{zoomed && viewport > 0 && <Overview blocks={blocks} pps={pps} full={full} offset={offset} viewport={viewport} onScroll={scrollTo} />}</div>
          </div>
        </div>
      )}
    </div>
  )
}

/// Ruler with time from the start (the clock time is unknown until then), grid lines and the finish flag.
function Ruler({ pps, total, width, height, bottom }: { pps: number; total: number; width: number; height: number; bottom: number }) {
  const ticks = Timeline.ticks(pps, width)
  const end = Timeline.inset + total * pps
  let minor = ''
  let major = ''
  let grid = ''
  for (const tick of ticks) {
    const x = Math.round(tick.x) + 0.5
    if (tick.major) {
      major += `M${x} 14V24`
      grid += `M${x} 26V${height}`
    } else {
      minor += `M${x} 19V24`
    }
  }
  return (
    <>
      <svg className="pte-ruler" width={width} height={height} aria-hidden>
        <path d={grid} className="pte-ruler__grid" />
        <path d={minor} className="pte-ruler__minor" />
        <path d={major} className="pte-ruler__major" />
        <path d={`M${end} 2V${bottom}`} className="pte-ruler__finish" />
      </svg>
      {ticks
        .filter((tick) => tick.major && (tick.x < end - 46 || tick.x > end + Timeline.trailingRoom))
        .map((tick) => (
          <span key={tick.time} className="pte-ruler__label tabular" style={{ left: tick.x + 3 }}>
            {tick.time === 0 ? t('start') : '+' + DurationText.clock(tick.time)}
          </span>
        ))}
      <span className="pte-ruler__end tabular" style={{ left: end + 4 }}>
        <FinishLineIcon />
        {DurationText.short(total)}
      </span>
    </>
  )
}

function Block({
  block,
  pps,
  height,
  active,
  lit,
  pointed,
  help,
  onPoint,
  plan,
  onRevert,
  onCommonBreak,
}: {
  block: PlanBlock
  pps: number
  height: number
  active: boolean
  lit: boolean
  /// Its lines are under the pointer in the trainer's text.
  pointed: boolean
  /// Hidden while an edge is dragged (the guide shows the value).
  help: string | null
  onPoint?: (inside: boolean) => void
  plan: TrainingPlan
  onRevert: () => void
  onCommonBreak: () => void
}) {
  const width = Math.max(2, block.duration * pps - 1)
  const exit = block.edge.kind === 'exit'
  const changed = blockChanged(block)
  // An exit of several times: solid up to its first time, the pink hatch after it, a tick at each later time. Its number
  // and «1 ч – 2 ч» stand in the wider of the two parts, not across the tick between them.
  const marked = exit && block.marks.length > 0 && block.duration > 0
  const at = (time: number) => `${(time / block.duration) * 100}%`
  const solid = marked ? Math.min(width, Math.max(2, block.marks[0] * pps)) : width
  const inHatch = marked && width - solid > solid
  const room = inHatch ? width - solid : solid
  // «2 мин 30 с» where it fits, else the number alone.
  const time = [PlannedExit.rangeText(block.duration, block.marks), PlanFormat.cell(block.duration)].find((text) => textWidth(text) <= room - 6)
  const className =
    'pte-block ' +
    (exit ? 'pte-block--exit' : block.own ? 'pte-block--pause pte-block--own' : 'pte-block--pause') +
    (marked ? ' pte-block--marked' : '') +
    (active ? ' is-active' : '') +
    (lit || pointed ? ' is-lit' : '') +
    (pointed && !active ? ' is-pointed' : '')
  const hasMenu = (changed && block.original !== null) || (!exit && block.own)
  const element = (
    <div
      className={className}
      onPointerEnter={onPoint && (() => onPoint(true))}
      onPointerLeave={onPoint && (() => onPoint(false))}
      style={{ left: Timeline.inset + block.start * pps, top: PLAN_TOP, width, height, ...(marked ? { ['--first' as string]: at(block.marks[0]) } : {}) }}
    >
      {marked && (
        <>
          <span className="pte-block__ext" style={{ left: at(block.marks[0]) }} />
          {block.marks.slice(1).map((mark) => (
            <span key={mark} className="pte-block__tick" style={{ left: at(mark) }} />
          ))}
        </>
      )}
      {exit ? (
        <span className={'pte-block__exit tabular' + (inHatch ? ' pte-block__exit--hatch' : '')} style={{ opacity: room >= 11 ? 1 : 0, ...(marked ? { width: room, marginLeft: inHatch ? solid : 0 } : {}) }}>
          <span className="pte-block__number">
            {block.number}
            {block.untilStanding && room >= 46 && <StandIcon />}
          </span>
          {time && <span className="pte-block__time">{time}</span>}
        </span>
      ) : (
        // «⏸ 5 мин» on a break of the exit's own. The common breaks, all alike, carry no words: their length is in the
        // review's «⏸ 2 мин» and the pointer's tip.
        block.own && width >= 48 && (
          <span className="pte-block__pause tabular">
            <BreakFilledIcon />
            {PlanFormat.cell(block.duration)}
          </span>
        )
      )}
      {changed && width > 18 && <span className="pte-block__dot" />}
    </div>
  )
  const tip = help && <span className="plan-tip">{help}</span>
  if (!hasMenu) {
    return (
      <Tooltip content={tip} side="top">
        {element}
      </Tooltip>
    )
  }
  return (
    <ContextMenu>
      <Tooltip content={tip} side="top">
        <ContextMenuTrigger asChild>{element}</ContextMenuTrigger>
      </Tooltip>
      <ContextMenuContent>
        {changed && block.original !== null && (
          <ContextMenuItem icon={<RevertIcon />} onSelect={onRevert}>
            {t('As the Trainer Wrote — %@', PlannedExit.rangeText(block.original, block.originalMarks ?? []))}
          </ContextMenuItem>
        )}
        {!exit && block.own && <ContextMenuItem onSelect={onCommonBreak}>{t('Default — %@', DurationText.short(plan.defaultBreak))}</ContextMenuItem>}
      </ContextMenuContent>
    </ContextMenu>
  )
}

let measure: CanvasRenderingContext2D | null = null
const widths = new Map<string, number>()

/// How wide a block's time is («1 ч – 2 ч» in the block's 10 px).
function textWidth(text: string): number {
  const known = widths.get(text)
  if (known !== undefined) return known
  measure ??= document.createElement('canvas').getContext('2d')
  if (!measure) return text.length * 6
  measure.font = `500 10px ${getComputedStyle(document.documentElement).getPropertyValue('--font-text') || 'sans-serif'}`
  const width = Math.ceil(measure.measureText(text).width)
  widths.set(text, width)
  return width
}

/// Vertical guide through the lane plus the live label «Выход 6 · 2 мин 30 с (+30 с)».
function EditGuide({ block, pps, full, bottom, reference }: { block: PlanBlock; pps: number; full: number; bottom: number; reference: number | null }) {
  const x = Timeline.inset + blockEnd(block) * pps
  const name = block.edge.kind === 'exit' ? t('Exit %lld', block.number) : t('Break after %lld', block.number)
  const delta = reference !== null ? block.duration - reference : 0
  return (
    <>
      <div className="pte-guide" style={{ left: x - 0.5, top: 24, height: bottom + 4 - 24 }} />
      <div className="pte-tip tabular" style={{ left: Math.min(Math.max(x, 110), full - 110) }}>
        {name} · <b>{PlanFormat.cell(block.duration)}</b>
        {delta !== 0 && <span className="pte-tip__extra"> ({PlanFormat.signed(delta)})</span>}
        {block.edge.kind === 'pause' && block.own && <span className="pte-tip__extra">{t(' · own')}</span>}
      </div>
    </>
  )
}

/// Zoomed in: the whole plan in miniature with the visible part framed (click or drag to scroll).
function Overview({ blocks, pps, full, offset, viewport, onScroll }: { blocks: PlanBlock[]; pps: number; full: number; offset: number; viewport: number; onScroll: (x: number) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    setWidth(element.clientWidth)
    return () => observer.disconnect()
  }, [])
  const inset = Timeline.inset
  const extent = Math.max(1, (full - inset * 2) / pps)
  const scale = Math.max(1, width - inset * 2) / extent
  const from = Math.max(0, (offset - inset) / pps)
  const to = Math.min(extent, (offset + viewport - inset) / pps)
  const scrollAt = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect()
    if (!box) return
    const time = (clientX - box.left - inset) / scale
    onScroll(inset + time * pps - viewport / 2)
  }
  return (
    <Tooltip content={t('The whole training — click or drag to scroll')} side="top">
      <div
        className="pte-overview"
        ref={ref}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          scrollAt(event.clientX)
          const move = (moveEvent: PointerEvent) => scrollAt(moveEvent.clientX)
          const up = () => {
            window.removeEventListener('pointermove', move)
            window.removeEventListener('pointerup', up)
          }
          window.addEventListener('pointermove', move)
          window.addEventListener('pointerup', up)
        }}
      >
        {width > 0 &&
          blocks.map((block) => (
            <span
              key={edgeKey(block.edge)}
              className={'pte-overview__block ' + (block.edge.kind === 'exit' ? 'pte-overview__block--exit' : block.own ? 'pte-overview__block--own' : 'pte-overview__block--break')}
              style={{ left: inset + block.start * scale, width: Math.max(1, block.duration * scale - 0.5) }}
            />
          ))}
        {width > 0 && <span className="pte-overview__frame" style={{ left: inset + from * scale - 2, width: Math.max(12, (to - from) * scale + 4) }} />}
      </div>
    </Tooltip>
  )
}
