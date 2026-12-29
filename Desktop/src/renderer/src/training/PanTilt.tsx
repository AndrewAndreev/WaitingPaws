import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { t } from '@shared/i18n'
import type { PanTiltDirection } from '@shared/api'
import { call, useStore } from '../store'
import { visibleCamera } from '../model'
import { CheckIcon, ChevronDownIcon, TurnIcon } from '../ui/icons'
import { Tooltip } from '../ui/kit'
import { useCameraModes } from './CameraModeMenu'

/// Turning a pan/tilt camera from the live view (the Mac's `CameraPanTilt`). Nothing on the picture turns the camera by
/// accident: turning is a mode switched on in the title bar. It shows a pad with four arrows, takes the arrow keys and
/// switches itself off after `IDLE` without presses. A press is one step of the motor, about a tenth of the frame;
/// holding repeats the step.
const IDLE = 10_000
/// Between steps while held: the motor needs ~0.4 s for one; faster commands only pile up in the camera.
const REPEAT = 450
/// A hold stops by itself after this many steps (a lost key-up must not spin the camera round).
const MAX_HELD_STEPS = 30

interface PanTiltStore {
  active: boolean
  held: PanTiltDirection | null
  failure: string | null
  /// When the mode switches itself off; every press moves it on.
  deadline: number
}

const usePanTilt = create<PanTiltStore>(() => ({ active: false, held: null, failure: null, deadline: 0 }))
let hold = 0

const touch = () => usePanTilt.setState({ deadline: Date.now() + IDLE })
const stop = () => {
  hold += 1
  usePanTilt.setState({ active: false, held: null, failure: null })
}

async function press(direction: PanTiltDirection): Promise<void> {
  const { active, held } = usePanTilt.getState()
  if (!active || held === direction) return
  const current = ++hold
  usePanTilt.setState({ held: direction })
  for (let steps = 0; steps < MAX_HELD_STEPS && hold === current; steps++) {
    touch()
    const failure = (await call('camera.turn', direction)) ?? null
    if (hold !== current && failure === null) return
    usePanTilt.setState({ failure })
    if (failure) break
    await new Promise((resolve) => setTimeout(resolve, REPEAT))
  }
  if (hold === current) usePanTilt.setState({ held: null })
}

/// Letting go of another arrow than the held one (two keys at once) changes nothing. A quick tap has sent its step.
function release(direction: PanTiltDirection): void {
  if (usePanTilt.getState().held !== direction) return
  hold += 1
  usePanTilt.setState({ held: null })
  touch()
}

/// The camera on screen turns: the main one (the second is only to look at here).
export function useCanTurn(): boolean {
  const app = useStore((store) => store.app)
  const chosen = useStore((store) => store.camera)
  const modes = useCameraModes()
  return Boolean(modes.panTilt && app?.server && visibleCamera(app.settings, chosen) === 'main')
}

/// «Повернуть» in the title bar.
export function TurnButton() {
  const can = useCanTurn()
  const active = usePanTilt((state) => state.active)
  if (!can) return null
  return (
    <Tooltip content={active ? t('Stop turning the camera · Esc') : t('Turn the camera with the arrows on the picture or on the keyboard')}>
      <button
        className="tb-btn"
        aria-pressed={active}
        onClick={() => {
          if (active) return stop()
          usePanTilt.setState({ active: true, failure: null })
          touch()
        }}
      >
        <TurnIcon />
        {t('Turn')}
      </button>
    </Tooltip>
  )
}

const KEYS: Record<string, PanTiltDirection> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }

/// Over the picture while the mode is on: a thin frame (the arrows act on the camera now) and the pad.
export function PanTiltOverlay() {
  const can = useCanTurn()
  const { active, held, failure, deadline } = usePanTilt()
  const [now, setNow] = useState(() => Date.now())
  const on = active && can

  useEffect(() => {
    if (active && !can) stop()
  }, [active, can])
  // Another page: the arrows are not on screen any more.
  useEffect(() => stop, [])
  useEffect(() => {
    if (!on) return
    const timer = window.setInterval(() => {
      setNow(Date.now())
      // A held arrow keeps the mode on.
      const state = usePanTilt.getState()
      if (state.held === null && Date.now() >= state.deadline) stop()
    }, 100)
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      if (document.querySelector('[role="dialog"], [role="menu"]')) return
      if (event.type === 'keydown' && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        return stop()
      }
      const direction = KEYS[event.key]
      if (!direction || event.ctrlKey || event.altKey || event.metaKey) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type === 'keyup') release(direction)
      else if (!event.repeat) void press(direction)
    }
    const onBlur = () => {
      const { held } = usePanTilt.getState()
      if (held) release(held)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [on])

  if (!on) return null
  const left = held ? 1 : Math.max(0, Math.min(1, (deadline - now) / IDLE))
  const arrow = (direction: PanTiltDirection, title: string) => (
    <button
      type="button"
      className={`turn-pad__arrow turn-pad__arrow--${direction}` + (held === direction ? ' is-held' : '')}
      aria-label={title}
      title={title}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.setPointerCapture(event.pointerId)
        void press(direction)
      }}
      onPointerUp={() => release(direction)}
      onPointerCancel={() => release(direction)}
    >
      <ChevronDownIcon />
    </button>
  )
  return (
    <>
      <div className="turn-frame" />
      <div className="turn-pad" role="group" aria-label={t('Turning the camera')} onPointerDown={(event) => event.stopPropagation()}>
        <div className="turn-pad__circle">
          {arrow('up', t('Tilt Up'))}
          {arrow('left', t('Turn Left'))}
          {arrow('right', t('Turn Right'))}
          {arrow('down', t('Tilt Down'))}
          <button type="button" className="turn-pad__done" style={{ ['--left' as string]: `${left * 360}deg` }} aria-label={t('Done')} title={t('Done') + ' (Esc)'} onClick={stop}>
            <CheckIcon />
          </button>
        </div>
        <div className="turn-pad__text">
          <strong>{t('Turning the camera')}</strong>
          <span className={failure ? 'is-failure' : undefined}>{failure ?? t('Or the arrow keys · Esc')}</span>
        </div>
      </div>
    </>
  )
}
