import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { t } from '@shared/i18n'
import type { TrainingPlan } from '@core/models'
import { effectivePlayerMode } from '@shared/settings'
import { call, useApp, useNow, useStore, type CameraSlot } from '../store'
import { hasSecondCamera, isConfigured, isRecordingClip, visibleCamera } from '../model'
import { CameraPlaceholder, CameraView } from '../player/CameraView'
import type { PlayerPhase } from '../player/CameraPlayer'
import { Button } from '../ui/kit'
import { CameraAddIcon } from '../ui/icons'
import { ui } from '../store'
import { Readout } from './Readout'
import { NewTrainingPanel } from './NewTrainingPanel'
import { SessionTimeline } from './SessionTimeline'
import { PlanTimelineEditor } from './PlanTimelineEditor'
import { ClipRecordingHUD } from './ClipRecordingHUD'
import { PanTiltOverlay } from './PanTilt'
import { DiagnosticsBar } from './DiagnosticsBar'
import { LiveSession } from './live'

/// The training page («Пульт»): camera and the panel on top, the timeline below. Before the start the panel offers one
/// button to paste the schedule, then the plan with the trainer's text, and the timeline shows it (editable with the
/// mouse); during the session it is the plan-and-actual timeline. Before anything is pasted there is nothing to lay out
/// in time: the camera takes the room. Recording without a training and «Только камера»: the picture takes the page.
export function TrainingPage() {
  const app = useApp()
  const cameraOnly = useStore((store) => store.cameraOnly)
  const plan = app.pendingPlan as TrainingPlan | null
  const clipMode = isRecordingClip(app) || (cameraOnly && !app.session)
  const timeline = !clipMode && (app.session || plan)
  const ref = useRef<HTMLDivElement>(null)
  const panel = usePanelWidth(ref, app.camera.videoSize)
  return (
    <div
      ref={ref}
      className={'console' + (clipMode ? ' console--clip' : '') + (timeline ? '' : ' console--no-timeline')}
      style={{ ['--panel-width' as string]: `${panel.width}px` }}
    >
      <div className="console__camera" ref={panel.camera}>
        <CameraArea />
        <PanTiltOverlay />
        {clipMode && <ClipRecordingHUD />}
      </div>
      {!clipMode && (
        <aside className="console__panel">
          <PanelEdge panel={panel} canFold={!app.session && isConfigured(app.settings)} />
          {app.session ? <LiveReadout /> : <NewTrainingPanel />}
        </aside>
      )}
      {timeline && <section className="console__timeline">{app.session ? <LiveTimeline /> : <PendingTimeline />}</section>}
    </div>
  )
}

function PendingTimeline() {
  const pointer = useStore((store) => store.planPointer)
  return <PlanTimelineEditor pointer={pointer} onPoint={(next) => ui.set({ planPointer: next })} />
}

// MARK: - The panel's width (the Mac's `ConsolePanelLayout`)

/// Wider than the Mac's 340: «Вставить расписание» with «Ctrl+Shift+V» in its button.
const MIN_PANEL = 380
const MAX_PANEL = 720
/// The camera keeps at least this much of the page.
const MIN_CAMERA = 420
/// Dragging the edge this far past the narrowest folds the panel away into «Только камера».
const FOLD_DISTANCE = 80
const PANEL_KEY = 'wp.panelWidth'

interface PanelWidth {
  width: number
  camera: RefObject<HTMLDivElement | null>
  /// The widest the page allows now.
  max: number
  setDragged: (width: number | null) => void
}

/// As wide as leaves the camera just the picture's width at its height (no black above and below) until the edge is
/// dragged; then the dragged width, kept. Within what the window allows.
function usePanelWidth(page: RefObject<HTMLDivElement | null>, video: { width: number; height: number } | null): PanelWidth {
  const camera = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ page: 0, camera: 0 })
  const [dragged, setDraggedState] = useState<number | null>(() => {
    try {
      return Number(localStorage.getItem(PANEL_KEY)) || null
    } catch {
      return null
    }
  })
  useLayoutEffect(() => {
    const read = () => setSize({ page: page.current?.clientWidth ?? 0, camera: camera.current?.clientHeight ?? 0 })
    read()
    const observer = new ResizeObserver(read)
    for (const element of [page.current, camera.current]) if (element) observer.observe(element)
    return () => observer.disconnect()
  }, [page])
  const max = size.page > 0 ? Math.max(MIN_PANEL, Math.min(MAX_PANEL, size.page - MIN_CAMERA)) : MAX_PANEL
  const aspect = video && video.width > 0 && video.height > 0 ? video.width / video.height : 16 / 9
  const fitted = size.page > 0 && size.camera > 0 ? size.page - size.camera * aspect : 380
  return {
    width: Math.round(Math.min(Math.max(dragged ?? fitted, MIN_PANEL), max)),
    camera,
    max,
    setDragged: (width) => {
      setDraggedState(width)
      try {
        if (width === null) localStorage.removeItem(PANEL_KEY)
        else localStorage.setItem(PANEL_KEY, String(Math.round(width)))
      } catch {
        // Remembering the width is a nicety.
      }
    },
  }
}

/// The panel's left edge: drag to resize, past the narrowest to the camera alone; a double click fits it to the picture
/// again.
function PanelEdge({ panel, canFold }: { panel: PanelWidth; canFold: boolean }) {
  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const start = panel.width
    document.body.classList.add('is-resizing-columns')
    const move = (moveEvent: PointerEvent) => {
      const proposed = start - (moveEvent.clientX - startX)
      if (canFold && proposed < MIN_PANEL - FOLD_DISTANCE) {
        // Opens again at the width it had before this drag.
        panel.setDragged(start)
        up()
        ui.set({ cameraOnly: true })
        return
      }
      panel.setDragged(Math.min(Math.max(proposed, MIN_PANEL), panel.max))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      document.body.classList.remove('is-resizing-columns')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  return (
    <div
      className="console__edge"
      onPointerDown={onPointerDown}
      onDoubleClick={() => panel.setDragged(null)}
      title={canFold ? t('Drag to resize; all the way to the right for camera only') : t('Drag to resize')}
      aria-hidden
    />
  )
}

function LiveReadout() {
  const app = useApp()
  const now = useNow(250)
  if (!app.session) return null
  return <Readout live={new LiveSession(app.session, now, app.recording.since)} />
}

function LiveTimeline() {
  const app = useApp()
  const now = useNow(1000)
  if (!app.session) return null
  return <SessionTimeline live={new LiveSession(app.session, now, app.recording.since)} />
}

/// The main camera and, when there is one, the second: both players stay connected, the switcher in the title bar
/// only changes which one is seen (the other is transparent, muted and lets the mouse through).
function CameraArea() {
  const app = useApp()
  const showPerformance = useStore((store) => store.app?.settings.showPerformance)
  const chosen = useStore((store) => store.camera)
  const secondReload = useStore((store) => store.secondCameraReload)
  const [delay, setDelay] = useState<{ buffer: number; network: number | null } | null>(null)
  const demoCamera = useStore((store) => store.demoCamera)
  if (demoCamera) return <img className="camera__demo" src={demoCamera} alt="" draggable={false} />
  if (!isConfigured(app.settings) || !app.server) {
    return (
      <CameraPlaceholder text={t('Without a camera: timer, schedule and log')}>
        <Button icon={<CameraAddIcon />} onClick={() => ui.set({ showCameraPicker: true })}>
          {t('Connect a Camera…')}
        </Button>
      </CameraPlaceholder>
    )
  }
  if (app.settings.connectionMode === 'embedded' && app.go2rtc.status !== 'running') {
    const failed = app.go2rtc.status === 'failed' || app.go2rtc.status === 'unavailable'
    return (
      <CameraPlaceholder text={failed ? app.go2rtc.message ?? t('go2rtc didn’t start') : t('Starting go2rtc…')}>
        {failed && <Button onClick={() => void call('go2rtc.restart')}>{t('Restart')}</Button>}
      </CameraPlaceholder>
    )
  }
  const shown = visibleCamera(app.settings, chosen)
  const live = (slot: CameraSlot) => (phase: PlayerPhase) => {
    const playing = phase.kind === 'playing' || phase.kind === 'stalled'
    if (ui.get().cameraLive[slot] !== playing) ui.set({ cameraLive: { ...ui.get().cameraLive, [slot]: playing } })
  }
  return (
    <div className="camera-stack">
      <div className={'camera-stack__layer' + (shown === 'main' ? '' : ' is-hidden')} aria-hidden={shown !== 'main'}>
        <CameraView
          baseURL={app.server.baseURL}
          stream={app.settings.streamName}
          mode={effectivePlayerMode(app.settings)}
          muted={!app.settings.audioEnabled || shown !== 'main'}
          reloadToken={app.camera.playerGeneration}
          zoomable
          onVideoSize={(width, height) => void call('camera.reportVideoSize', width, height)}
          onDelay={(buffer, network) => setDelay({ buffer, network })}
          onPhase={live('main')}
        >
          {showPerformance && <DiagnosticsBar delay={delay} />}
        </CameraView>
      </div>
      {hasSecondCamera(app.settings) && (
        <div className={'camera-stack__layer' + (shown === 'second' ? '' : ' is-hidden')} aria-hidden={shown !== 'second'}>
          <CameraView
            baseURL={app.server.baseURL}
            stream={app.settings.secondStreamName}
            mode={effectivePlayerMode(app.settings)}
            muted={!app.settings.audioEnabled || shown !== 'second'}
            reloadToken={secondReload}
            zoomable
            onPhase={live('second')}
          />
        </div>
      )}
    </div>
  )
}
