import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import logo from '../assets/logo.svg'
import type { AppState } from '@shared/api'
import { secondCameraDisplayName } from '@shared/settings'
import { call, ui, useNow, useStore, type CameraSlot, type Route } from '../store'
import { cameraName, cameraOnline, formatTime, isConfigured, isRecording, visibleCamera } from '../model'
import { FinishIcon, RecordIcon, SoundOffIcon, SoundOnIcon } from '../ui/icons'
import { Tooltip } from '../ui/kit'
import { CameraMenu, qualityTitle } from '../training/CameraMenu'
import { TurnButton } from '../training/PanTilt'
import { toggleRecording } from '../actions'
import { LinkedPhonesButton } from './LinkedPhones'
import { UpdateButton } from './UpdateButton'

/// The window's title bar: identity on the left, the camera's status and the training's global commands on the
/// right, then the system caption buttons (drawn by Windows: Snap Layouts keep working).
export function TitleBar() {
  const app = useStore((store) => store.app)!
  const route = useStore((store) => store.route)
  const setUp = isConfigured(app.settings) || app.settings.withoutCamera
  const camera = useStore((store) => store.camera)
  const { title, subtitle } = titles(app, route, camera)
  return (
    <header className="titlebar">
      <div className="titlebar__brand">
        <img className="titlebar__logo" src={logo} alt="" draggable={false} />
      </div>
      <div className="titlebar__title">
        <strong>{title}</strong>
        {subtitle && <span>{subtitle}</span>}
      </div>
      {setUp && route === 'training' && <TrainingCommands />}
    </header>
  )
}

function titles(app: AppState, route: Route, camera: CameraSlot): { title: string; subtitle: string } {
  if (route === 'history') return { title: t('History'), subtitle: 'Waiting Paws' }
  if (route === 'settings') return { title: t('Settings'), subtitle: 'Waiting Paws' }
  if (!isConfigured(app.settings) && !app.settings.withoutCamera) return { title: 'Waiting Paws', subtitle: '' }
  const session = app.session
  if (session) {
    const trainers = session.plan.trainers ? `${session.plan.trainers} · ` : ''
    return { title: session.plan.title, subtitle: trainers + t('since %@', formatTime(session.startedAt)) }
  }
  if (app.pendingPlan) {
    const trainers = app.pendingPlan.trainers ? `${app.pendingPlan.trainers} · ` : ''
    return { title: app.pendingPlan.title, subtitle: trainers + t('not started') }
  }
  if (!isConfigured(app.settings)) return { title: 'Waiting Paws', subtitle: t('new training') }
  // The camera on screen: whether it is there, and its quality.
  const shown = visibleCamera(app.settings, camera)
  const name = (shown === 'second' ? secondCameraDisplayName(app.settings) : cameraName(app)) || 'Waiting Paws'
  if (isRecording(app)) return { title: name, subtitle: t('recording') }
  const online = cameraOnline(app)
  const quality = shown === 'main' ? app.camera.xiaomiQuality : null
  return { title: name, subtitle: online ? t('online') + (quality && quality !== 'auto' ? ` · ${qualityTitle(quality)}` : '') : t('offline') }
}

/// As the Mac's header: the camera, a new version, recording (only once something records, or during a training: before
/// it «Без тренировки ▾» is the way to record) and sound, the linked iPhones, «Завершить».
function TrainingCommands() {
  const app = useStore((store) => store.app)!
  const configured = isConfigured(app.settings)
  const audio = app.settings.audioEnabled
  return (
    <div className="titlebar__commands">
      {configured && <CameraMenu />}
      {configured && <TurnButton />}
      {/* A new version waits: outside a training or a recording only, as on the Mac. */}
      {!app.session && !isRecording(app) && <UpdateButton />}
      {(app.session || isRecording(app)) && configured && <RecordButton />}
      {configured && (
        <Tooltip content={audio ? t('Turn off camera sound in the app (recordings always include sound)') : t('Turn on camera sound in the app (recordings always include sound)')}>
          <button className="tb-btn" onClick={() => void call('settings.update', { audioEnabled: !audio })} aria-pressed={audio}>
            {audio ? <SoundOnIcon /> : <SoundOffIcon />}
            {t('Sound')}
          </button>
        </Tooltip>
      )}
      <LinkedPhonesButton />
      {!cameraOnline(app) && configured && <span className="badge badge--warning">{t('go2rtc is not running')}</span>}
      {app.session && (
        <Tooltip content={t('Finish Training') + ' (Ctrl+.)'}>
          <button className="tb-btn" onClick={() => ui.set({ confirmFinish: true })}>
            <FinishIcon />
            {t('Finish')}
          </button>
        </Tooltip>
      )}
    </div>
  )
}

/// «● REC» alone (the time recorded is in the tip, so the group doesn't grow every minute), or «Запись» (Ctrl+R).
function RecordButton() {
  const app = useStore((store) => store.app)!
  const now = useNow(1000)
  const recording = isRecording(app)
  if (recording) {
    const since = app.recording.since
    return (
      <Tooltip content={`REC ${since ? DurationText.clock((now - since) / 1000) : '…'} — ${t('Stop Recording')} (Ctrl+R)`}>
        <button className="tb-btn tb-btn--rec" onClick={() => toggleRecording(app)} aria-label={t('Stop Recording')}>
          <span className="dot dot--rec" />
          REC
        </button>
      </Tooltip>
    )
  }
  return (
    <Tooltip content={t('Record Video') + ' (Ctrl+R)'}>
      <button className="tb-btn" onClick={() => void call('recording.toggle')}>
        <RecordIcon />
        {t('Record')}
      </button>
    </Tooltip>
  )
}
