import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import type { TrainingPlan } from '@core/models'
import { BreakFilledIcon, CalendarIcon, DoNotEnterIcon, EarlyEntryIcon, RuleIcon } from '../ui/icons'
import { exitOfLine, linePointer, linesOfExits, linesOfPointer, lineWords, planTextLink, type PlanPointer, type PlanTextLink, type TrainerLine } from './trainerText'
import '../styles/plan.css'

export type { PlanPointer } from './trainerText'

/// The trainer's text as she wrote it, with what the plan made of each line at its side (the Mac's `MacTrainerTextView`):
/// an exit's line carries the exit's number as the timeline's blocks do (the plan's number, so after a reorder the
/// row's), the lines under it a thin stem down from it; a line for the whole training the sign of what it set (⏸ the
/// common break, ⛔ the wait for quiet, 🏃 common conditions, 🔖 the false-start rule); a note nothing, in quieter words. No
/// line numbers, legend or words about it. The lines of the `lit` exits (the rows selected, the exit under way) are one
/// pink block, those of `pointed` (what the pointer is over on the plan's side) a quieter one, of the `dimmed` exits
/// (done) faded. `colorsOnlyLit`: colour only in the lit lines (during a training). It scrolls inside its own box and
/// takes the height its parent gives it.
export function TrainerTextView({
  plan,
  lit,
  dimmed,
  colorsOnlyLit = false,
  focusExit = null,
  pointed = null,
  onPoint,
  onSelectExit,
  className,
}: {
  plan: TrainingPlan
  /// Exit ids.
  lit: ReadonlySet<string>
  dimmed: ReadonlySet<string>
  colorsOnlyLit?: boolean
  /// The exit kept in view, with the least scrolling that shows it.
  focusExit?: string | null
  pointed?: PlanPointer | null
  onPoint?: (pointer: PlanPointer | null) => void
  onSelectExit?: (id: string) => void
  className?: string
}) {
  const link = useMemo(() => planTextLink(plan), [plan])
  const litLines = useMemo(() => linesOfExits(link, lit), [link, lit])
  const dimmedLines = useMemo(() => linesOfExits(link, dimmed), [link, dimmed])
  const pointedLines = useMemo(() => linesOfPointer(link, pointed), [link, pointed])
  const focusLines = useMemo(() => (focusExit === null ? [] : [...linesOfExits(link, [focusExit])]), [link, focusExit])
  const ref = useRef<HTMLDivElement>(null)
  useKeepInView(ref, focusExit, focusLines)

  const markOf = (line: TrainerLine | undefined) => (!line ? '' : litLines.has(line.id) ? 'lit' : pointedLines.has(line.id) ? 'pointed' : '')
  return (
    <div className={'tt' + (onSelectExit ? ' tt--links' : ' selectable') + (className ? ` ${className}` : '')} ref={ref}>
      {link.lines.map((line, index) => {
        const mark = markOf(line)
        // A marked run of lines is one block, drawn by its rows and rounded only at its ends.
        const ends = mark
          ? ` is-${mark}` + (markOf(link.lines[index - 1]) !== mark ? ' is-first' : '') + (markOf(link.lines[index + 1]) !== mark ? ' is-last' : '')
          : ''
        if (line.kind === 'blank') return <div key={line.id} className={'tt-line tt-line--blank' + ends} />
        const muted = colorsOnlyLit && !litLines.has(line.id)
        const exit = exitOfLine(link, line)
        const selects = exit !== null && onSelectExit !== undefined
        return (
          <div
            key={line.id}
            className={`tt-line tt-line--${line.target.kind}${ends}` + (muted ? ' is-muted' : '') + (selects ? ' is-clickable' : '')}
            data-line={line.id}
            onMouseEnter={onPoint && (() => onPoint(linePointer(link, line)))}
            onMouseLeave={onPoint && (() => onPoint(null))}
            onClick={selects ? () => onSelectExit(exit.id) : undefined}
          >
            <span className={'tt-line__gutter' + (dimmedLines.has(line.id) ? ' is-dimmed' : '')}>
              <Gutter link={link} line={line} filled={mark !== ''} muted={muted} />
            </span>
            <span className={'tt-line__text' + (dimmedLines.has(line.id) ? ' is-dimmed' : '')}>
              {lineWords(link, line, muted).map((run, at) => (
                <span key={at} className={`tt-w tt-w--${run.role}` + (run.stale ? ' is-stale' : '')}>
                  {run.text.split(emoji).map((part, i) =>
                    // A quiet word's colour is see-through, and an emoji painted with it would come out dull.
                    i % 2 ? (
                      <span key={i} className="tt-emoji">
                        {part}
                      </span>
                    ) : (
                      part
                    ),
                  )}
                </span>
              ))}
            </span>
          </div>
        )
      })}
    </div>
  )
}

/// An emoji as a part of its own («➡️», «🟡», with its variation selector).
const emoji = /(\p{Extended_Pictographic}[\uFE0E\uFE0F]?)/u

function Gutter({ link, line, filled, muted }: { link: PlanTextLink; line: TrainerLine; filled: boolean; muted: boolean }): ReactNode {
  switch (line.target.kind) {
    case 'exit':
      return <ExitBadge number={exitOfLine(link, line)?.number ?? null} filled={filled} muted={muted} />
    case 'underExit':
      return <span className="tt-line__stem" />
    case 'header':
      return <CalendarIcon className="tt-line__sign" />
    case 'commonBreak':
      return <BreakFilledIcon className="tt-line__sign tt-line__sign--break" />
    case 'commonCondition':
      return <EarlyEntryIcon className="tt-line__sign tt-line__sign--entry" />
    case 'quietRule':
      return <DoNotEnterIcon className="tt-line__sign tt-line__sign--quiet" />
    case 'falseStartRule':
      return <RuleIcon className="tt-line__sign tt-line__sign--rule" />
    case 'none':
      return null
  }
}

/// An exit's number in the trainer's text and in the review's table, the pink of the timeline's exit blocks: a quiet
/// tint, solid while its lines or its row are lit; grey when `muted`. «–» for an exit line whose exit is gone.
export function ExitBadge({ number, filled = false, muted = false }: { number: number | null; filled?: boolean; muted?: boolean }) {
  return (
    <span className={'exit-badge tabular' + (filled ? ' is-filled' : '') + (muted ? ' is-muted' : '') + (number === null ? ' is-gone' : '')}>
      {number ?? '–'}
    </span>
  )
}

/// Brings the lines of the focused exit into view with the least scrolling: at once at first and when the box changes
/// its height, sliding when the exit changes.
function useKeepInView(ref: React.RefObject<HTMLDivElement | null>, focus: string | null, lines: number[]) {
  const shown = useRef<string | null>(null)
  const current = useRef(lines)
  current.current = lines
  const frame = useRef(0)

  const target = (): number | null => {
    const box = ref.current
    const ids = current.current
    if (!box || !ids.length) return null
    const rows = [Math.min(...ids), Math.max(...ids)].map((id) => box.querySelector<HTMLElement>(`[data-line="${id}"]`))
    if (!rows[0] || !rows[1]) return null
    // A line's room above and below, so the block doesn't stick to the edge.
    const top = rows[0].offsetTop - 8
    const bottom = rows[1].offsetTop + rows[1].offsetHeight + 8
    const least = Math.min(top, Math.max(box.scrollTop, bottom - box.clientHeight))
    return Math.max(0, Math.min(box.scrollHeight - box.clientHeight, least))
  }

  useLayoutEffect(() => {
    const box = ref.current
    const to = target()
    cancelAnimationFrame(frame.current)
    const slides = shown.current !== null && shown.current !== focus && !document.hidden && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    shown.current = focus
    if (!box || to === null || Math.abs(to - box.scrollTop) < 1) return
    if (!slides) {
      box.scrollTop = to
      return
    }
    // Not `behavior: 'smooth'`: it stops short when another list starts to scroll at the same moment.
    const from = box.scrollTop
    const start = performance.now()
    const step = (now: number) => {
      const part = Math.min(1, (now - start) / 300)
      box.scrollTop = from + (to - from) * (1 - (1 - part) ** 3)
      if (part < 1) frame.current = requestAnimationFrame(step)
    }
    frame.current = requestAnimationFrame(step)
    // The lines of an exit don't move while it stays the same one.
  }, [focus, lines.length === 0])

  useEffect(() => {
    const box = ref.current
    if (!box) return
    let height = box.clientHeight
    const observer = new ResizeObserver(() => {
      if (box.clientHeight === height) return
      height = box.clientHeight
      const to = target()
      if (to !== null) box.scrollTop = to
    })
    observer.observe(box)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame.current)
    }
  }, [])
}
