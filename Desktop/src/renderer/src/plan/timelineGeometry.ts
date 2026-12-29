// Geometry and editing of the plan timeline (port of the logic in `MacPlanTimelineEditor`): blocks of exits and
// breaks laid out from the start, the time scale with zoom, the ruler steps, and the drag of a block's right edge
// (5 s steps, everything after it moves, a changed break becomes the exit's own break).
import { t } from '@shared/i18n'
import { deepEqual } from '@core/codable'
import { PlannedExit, TrainingPlan } from '@core/models'
import type { PlanPointer } from './trainerText'

export type BlockKind = 'exit' | 'pause'

/// Right edge of one block: the exit at `index` or the break after it.
export interface BlockEdge {
  index: number
  kind: BlockKind
}

export interface PlanBlock {
  edge: BlockEdge
  exitId: string
  /// Seconds from the start of the training.
  start: number
  duration: number
  /// Value in the trainer's text (null: the exit is not in it).
  original: number | null
  number: number
  /// A break of its own (not the plan's common break).
  own: boolean
  untilStanding: boolean
  /// An exit of several times («50мин - 1ч 10мин - 1ч 30мин»): its earlier times, seconds from its start (the block
  /// is solid up to the first, hatched after it, a tick at the others). Empty otherwise.
  marks: number[]
  /// The marks in the trainer's text (null: not in it).
  originalMarks: number[] | null
}

export const edgeKey = (edge: BlockEdge) => `${edge.kind}:${edge.index}`
export const sameEdge = (a: BlockEdge | null | undefined, b: BlockEdge | null | undefined) =>
  !!a && !!b && a.index === b.index && a.kind === b.kind

/// What the pointer is over when it is over the block: its lines light in the trainer's text.
export const blockPointer = (block: PlanBlock): PlanPointer => ({ kind: block.edge.kind === 'exit' ? 'exit' : 'breakAfter', id: block.exitId })

/// The block's lines are under the pointer in the trainer's text (a common break: «Все перерывы…»).
export function isPointed(block: PlanBlock, pointer: PlanPointer | null): boolean {
  if (pointer === null) return false
  if (pointer.kind === 'commonBreak') return block.edge.kind === 'pause' && !block.own
  const own = blockPointer(block)
  return 'id' in pointer && 'id' in own && pointer.kind === own.kind && pointer.id === own.id
}

export const blockEnd = (block: PlanBlock) => block.start + block.duration
/// The exit's time is the trainer's when both its length and its marks are.
export const blockChanged = (block: PlanBlock) =>
  block.original !== null && (block.original !== block.duration || !deepEqual(block.originalMarks ?? [], block.marks))

/// The marks an exit shows: an extra exit has none.
const shownMarks = (exit: PlannedExit) => (PlannedExit.hasMarks(exit) ? exit.marks : [])

export function planBlocks(plan: TrainingPlan, original: TrainingPlan | null): PlanBlock[] {
  let time = 0
  const result: PlanBlock[] = []
  plan.exits.forEach((exit, index) => {
    const source = original ? original.exits.findIndex((item) => item.id === exit.id) : -1
    result.push({
      edge: { index, kind: 'exit' },
      exitId: exit.id,
      start: time,
      duration: exit.duration,
      original: source >= 0 ? original!.exits[source].duration : null,
      number: exit.number,
      own: false,
      untilStanding: PlannedExit.endsWhenStanding(exit),
      marks: shownMarks(exit),
      originalMarks: source >= 0 ? shownMarks(original!.exits[source]) : null,
    })
    time += exit.duration
    if (index < plan.exits.length - 1) {
      const pause = TrainingPlan.breakAfter(plan, index)
      result.push({
        edge: { index, kind: 'pause' },
        exitId: exit.id,
        start: time,
        duration: pause,
        original: source >= 0 ? TrainingPlan.breakAfter(original!, source) : null,
        number: exit.number,
        own: exit.breakAfter !== null,
        untilStanding: false,
        marks: [],
        originalMarks: source >= 0 ? [] : null,
      })
      time += pause
    }
  })
  return result
}

/// «Выход 6 · 2 мин или до вставания · у тренера 1 мин», «Выход 4 · 50 мин – 1 ч 30 мин».
export function blockHelp(block: PlanBlock): string {
  const length = PlannedExit.rangeText(block.duration, block.marks)
  let text: string
  if (block.edge.kind === 'exit') {
    text = block.untilStanding ? t('Exit %lld · %@ or until the dog stands', block.number, length) : t('Exit %lld · %@', block.number, length)
  } else {
    text = block.own ? t('Break after exit %lld · %@, own', block.number, length) : t('Break after exit %lld · %@', block.number, length)
  }
  if (blockChanged(block) && block.original !== null) {
    text = t('%@ · trainer wrote %@', text, PlannedExit.rangeText(block.original, block.originalMarks ?? []))
  }
  return text
}

/// Exits, their order, their times (marks too) and the effective breaks differ from the trainer's plan (title edits
/// don't count).
export function differs(plan: TrainingPlan, original: TrainingPlan): boolean {
  const schedule = (item: TrainingPlan) =>
    item.exits.map((exit, index) => ({
      id: exit.id,
      duration: exit.duration,
      marks: exit.marks ?? [],
      pause: index < item.exits.length - 1 ? TrainingPlan.breakAfter(item, index) : 0,
    }))
  return JSON.stringify(schedule(plan)) !== JSON.stringify(schedule(original))
}

/// «Как у тренера»: the exits and breaks from the trainer's text (title, date and trainers stay).
export function revertedToOriginal(plan: TrainingPlan, original: TrainingPlan): TrainingPlan {
  return { ...plan, exits: original.exits, defaultBreak: original.defaultBreak }
}

export function blockValue(plan: TrainingPlan, edge: BlockEdge): number {
  if (edge.index < 0 || edge.index >= plan.exits.length) return 0
  return edge.kind === 'exit' ? plan.exits[edge.index].duration : TrainingPlan.breakAfter(plan, edge.index)
}

/// A new length of one block. Back at the common break, a break is «как у всех» again (if the trainer had it so),
/// otherwise it becomes the exit's own break. An exit keeps its marks under its new time (`PlannedExit.updated`);
/// `marks`: the ones to keep instead of the exit's own — a drag passes those it started with, so an edge dragged
/// back over a mark brings the mark back.
export function withBlockValue(
  plan: TrainingPlan,
  original: TrainingPlan | null,
  edge: BlockEdge,
  value: number,
  marks?: readonly number[],
): TrainingPlan {
  if (edge.index < 0 || edge.index >= plan.exits.length) return plan
  const exits = [...plan.exits]
  const exit = exits[edge.index]
  if (edge.kind === 'exit') {
    exits[edge.index] = PlannedExit.updated(exit, marks ? { duration: value, marks: [...marks] } : { duration: value })
  } else {
    const source = original?.exits.find((item) => item.id === exit.id)
    const wasCommon = source ? source.breakAfter === null : true
    exits[edge.index] = { ...exit, breakAfter: value === plan.defaultBreak && wasCommon ? null : value }
  }
  return { ...plan, exits }
}

/// «Как у тренера» of one block: the trainer's length back, an exit's marks with it.
export function withOriginalBlock(plan: TrainingPlan, original: TrainingPlan | null, edge: BlockEdge): TrainingPlan {
  const block = planBlocks(plan, original).find((item) => sameEdge(item.edge, edge))
  if (!block || block.original === null) return plan
  return withBlockValue(plan, original, edge, block.original, edge.kind === 'exit' ? block.originalMarks ?? [] : undefined)
}

export const Timeline = {
  /// Left padding of the lanes inside the scrolled area.
  inset: 12,
  /// Room after the plan for the finish flag and its time, «2 ч 4 мин 25 с».
  trailingRoom: 116,
  zoomSteps: [1, 1.5, 2, 3, 4, 6, 8, 12] as readonly number[],
  maxZoom: 12,
  /// Drag step with Shift (and of the arrow keys); a plain drag goes by the second.
  snap: 5,
  maxDuration: 60 * 60,

  /// Seconds that fit the width at 100 %: the longer of the two plans.
  fitSpan(plan: TrainingPlan, original: TrainingPlan | null): number {
    return Math.max(60, original ? TrainingPlan.estimatedDuration(original) : 0, TrainingPlan.estimatedDuration(plan))
  },

  pointsPerSecond(width: number, span: number, zoom: number): number {
    return (Math.max(120, width - Timeline.inset - Timeline.trailingRoom) / span) * zoom
  },

  contentWidth(width: number, span: number, total: number, pps: number): number {
    return Math.max(width, Timeline.inset + Math.max(span, total) * pps + Timeline.trailingRoom)
  },

  /// Ruler labels at least ~64 px apart, up to one an hour (several exits of «1 час - 2 часа»).
  labelStep(pps: number): number {
    return [10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find((step) => step * pps >= 64) ?? 3600
  },

  minorStep(pps: number, label: number): number {
    return [5, 10, 15, 30, 60, 120, 300].find((step) => label % step === 0 && step * pps >= 12) ?? label
  },

  /// Ticks of the ruler from the start to the right edge of the content.
  ticks(pps: number, width: number): { time: number; x: number; major: boolean }[] {
    const label = Timeline.labelStep(pps)
    const minor = Timeline.minorStep(pps, label)
    const ticks: { time: number; x: number; major: boolean }[] = []
    for (let time = 0; Timeline.inset + time * pps <= width; time += minor) {
      ticks.push({ time, x: Timeline.inset + time * pps, major: Math.trunc(time) % Math.trunc(label) === 0 })
    }
    return ticks
  },

  /// Dragging an edge by `dx` pixels from where it started: 5 s steps, exits from 5 s and breaks from 30 s (unless the
  /// trainer wrote less), up to an hour — or to what the trainer wrote past it («50мин - 1ч 30мин»): such a block
  /// doesn't jump to an hour at the first touch.
  resized(startValue: number, dx: number, pps: number, kind: BlockKind, step = 5): number {
    const raw = startValue + dx / pps
    const snapped = Math.round(raw / step) * step
    const minimum = Math.min(kind === 'exit' ? 5 : 30, startValue)
    return Math.min(Math.max(snapped, minimum), Math.max(Timeline.maxDuration, startValue))
  },

  /// Keyboard (arrows on a focused edge): one step, the same limits as the drag.
  nudged(value: number, direction: 1 | -1, kind: BlockKind): number {
    const next = value + direction * Timeline.snap
    const minimum = Math.min(kind === 'exit' ? 5 : 30, value)
    return Math.min(Math.max(next, direction < 0 ? minimum : 0), Math.max(Timeline.maxDuration, value))
  },

  /// The next zoom step in or out (the value itself when there is none).
  steppedZoom(zoom: number, direction: 1 | -1): number {
    const steps = Timeline.zoomSteps
    const next = direction > 0 ? steps.find((step) => step > zoom + 0.01) : [...steps].reverse().find((step) => step < zoom - 0.01)
    return next ?? zoom
  },

  clampZoom(zoom: number): number {
    return Math.min(Math.max(zoom, 1), Timeline.maxZoom)
  },

  /// Scroll offset that keeps the moment `time` at `anchor` px of the visible area after zooming.
  anchoredOffset(time: number, anchor: number, pps: number, contentWidth: number, viewport: number): number {
    const maxOffset = Math.max(0, contentWidth - viewport)
    return Math.min(Math.max(0, Timeline.inset + time * pps - anchor), maxOffset)
  },

  /// The moment under `anchor` px of the visible area.
  timeAt(offset: number, anchor: number, pps: number): number {
    return (offset + anchor - Timeline.inset) / pps
  },
}
