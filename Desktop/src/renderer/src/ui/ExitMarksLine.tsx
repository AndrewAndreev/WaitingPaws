import { DurationText } from '@core/durationText'
import { useSize } from '../history/useSize'

/// «50:00», «1:10», «0:45»: a time under an exit's line — under an hour the clock, from an hour its hours and minutes.
export function markLabel(seconds: number): string {
  const total = DurationText.wholeSeconds(seconds)
  if (total < 3600) return DurationText.clock(seconds)
  return `${Math.floor(total / 3600)}:${String(Math.floor((total % 3600) / 60)).padStart(2, '0')}`
}

/// Room a label under the line takes (11 px digits): one closer than this to the next is left out.
const LABEL_ROOM = 11 * 3.4

/// The line of an exit of several times, «50мин - 1ч 10мин - 1ч 30мин» (the owner's pick, 2026-12-03: ticks and the
/// extension apart, nothing else; the Mac's and iPhone's `MarkedLine`). It spans 0…`duration`, filled to `elapsed`
/// (the colour comes from the place it is in: the phase's tint in the readout); what is not filled yet from the first
/// mark to the end is the extension, hatched in the exit's pink; a short tick at each mark (not at the end), brighter
/// once passed; under the line the marks' times and the end's. `elapsed` null: a plan's row, nothing filled.
export function ExitMarksLine({
  marks,
  duration,
  elapsed,
  labels = true,
  className,
}: {
  marks: readonly number[]
  duration: number
  elapsed: number | null
  labels?: boolean
  className?: string
}) {
  const [size, ref] = useSize<HTMLDivElement>()
  const shownMarks = marks.filter((mark) => mark > 0 && mark < duration)
  if (!(duration > 0) || shownMarks.length === 0) return null
  const at = (time: number) => `${Math.min(100, Math.max(0, (time / duration) * 100))}%`
  const passed = (time: number) => elapsed !== null && elapsed >= time
  const filled = elapsed === null ? 0 : Math.min(1, Math.max(0, elapsed / duration))
  const width = size.width
  const labelled = shownMarks.filter((mark, index) => {
    if (width <= 0) return true
    const x = (width * mark) / duration
    const next = index + 1 < shownMarks.length ? (width * shownMarks[index + 1]) / duration : width - LABEL_ROOM / 2
    return next - x >= LABEL_ROOM
  })
  return (
    <div
      className={'marks-line' + (className ? ` ${className}` : '')}
      ref={ref}
      role="img"
      aria-label={[...shownMarks, duration].map(markLabel).join(', ')}
    >
      <div className="marks-line__bar">
        <div className="marks-line__track">
          <span className="marks-line__ext" style={{ left: at(shownMarks[0]) }} />
          {elapsed !== null && <span className="marks-line__fill" style={{ width: `${filled * 100}%` }} />}
        </div>
        {shownMarks.map((mark) => (
          <span key={mark} className={'marks-line__tick' + (passed(mark) ? ' is-passed' : '')} style={{ left: at(mark) }} />
        ))}
      </div>
      {labels && (
        <div className="marks-line__labels tabular">
          {labelled.map((mark) => (
            <span key={mark} className={'marks-line__label' + (passed(mark) ? ' is-passed' : '')} style={{ left: `max(${LABEL_ROOM / 2}px, ${at(mark)})` }}>
              {markLabel(mark)}
            </span>
          ))}
          <span className={'marks-line__label marks-line__label--end' + (passed(duration) ? ' is-passed' : '')}>{markLabel(duration)}</span>
        </div>
      )}
    </div>
  )
}
