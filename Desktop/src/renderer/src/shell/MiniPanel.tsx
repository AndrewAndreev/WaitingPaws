import { useEffect, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { call, ui, useNow, useStore } from '../store'
import { isRecording } from '../model'
import { falseStart, primaryStep, primaryStepTitle } from '../actions'
import { LiveSession } from '../training/live'
import { useAppearance } from './appearance'
import { DoorStepIcon } from '../training/Readout'
import { FalseStartIcon, FinishIcon, PawFilledIcon, RestoreIcon, StopFilledIcon } from '../ui/icons'

/// While the main window is minimized during a training or a recording, a compact always-on-top strip with the timer
/// and the next step floats at the bottom of the screen (the Mac app's minimized panel, Windows Clock's compact
/// overlay). It lives in its own small window (`index.html#mini`), driven by the same state.
export function MiniPanel() {
  const app = useStore((store) => store.app)
  const now = useNow(500)
  // «Остановить» and, in the last break, «Завершить» ask right in the strip: «Продолжить» takes the button's place and
  // it moves to its right, so a double click lands on the safe one. The question goes away by itself after a few seconds.
  const [asking, setAsking] = useState<'stop' | 'finish' | null>(null)
  useEffect(() => {
    if (!asking) return
    const timer = setTimeout(() => setAsking(null), 5000)
    return () => clearTimeout(timer)
  }, [asking])
  useEffect(() => window.wp.onState((state) => ui.set({ app: state })), [])
  useAppearance(app ?? null)
  useEffect(() => {
    document.documentElement.classList.add('mini')
  }, [])
  if (!app) return null
  const session = app.session
  const live = session ? new LiveSession(session, now, app.recording.since) : null
  const recording = isRecording(app)
  const lastBreak = live?.phase.kind === 'breakTime' && live.phase.nextExitIndex === null
  return (
    <div className="mini" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
      <span className="mini__paw">
        <PawFilledIcon />
      </span>
      {recording && (
        <span className="mini__rec tabular">
          <span className="dot dot--rec" />
          REC {app.recording.since ? DurationText.clock((now - app.recording.since) / 1000) : '…'}
        </span>
      )}
      {live && session ? (
        <>
          <span className="mini__sep" />
          <span className={`mini__ring tint-${live.tint}`} style={{ ['--progress' as string]: `${Math.round(live.progress * 100)}%` }}>
            {live.currentExit?.number ?? '✓'}
          </span>
          <div className="mini__text">
            <strong className="ellipsis">{`${live.title} · ${live.phaseName}`}</strong>
            <span className="ellipsis">{live.subtitle}</span>
          </div>
          <span className={`mini__timer tabular tint-${live.tint}`}>{live.timerText}</span>
          <span className="mini__sep" />
          {lastBreak ? (
            <Question
              open={asking === 'finish'}
              title={t('Finish')}
              icon={<FinishIcon />}
              onAsk={() => setAsking('finish')}
              onKeep={() => setAsking(null)}
              onConfirm={() => {
                setAsking(null)
                void call('session.command', 'finish')
              }}
            />
          ) : !live.isFinished && (
            <button className={'mini__btn mini__btn--primary' + (live.isAway ? ' mini__btn--rest' : '')} onClick={() => void primaryStep()}>
              <DoorStepIcon entering={live.isAway} />
              {primaryStepTitle(session)}
            </button>
          )}
          {live.canFalseStart && !live.isReady && (
            <button className="mini__btn mini__btn--warn" onClick={() => falseStart()} title={t('False Start') + ' (Backspace)'}>
              <FalseStartIcon />
              {t('False Start')}
            </button>
          )}
        </>
      ) : (
        <>
          <span className="mini__text">
            <strong>{asking === 'stop' ? t('Stop recording?') : t('Recording without training')}</strong>
          </span>
          <Question
            open={asking === 'stop'}
            title={t('Stop')}
            icon={<StopFilledIcon />}
            danger
            onAsk={() => setAsking('stop')}
            onKeep={() => setAsking(null)}
            onConfirm={() => {
              setAsking(null)
              void call('recording.stop')
            }}
          />
        </>
      )}
      <button className="mini__btn mini__btn--round" onClick={() => void call('window.restore')} title={t('Restore the training window')}>
        <RestoreIcon />
      </button>
    </div>
  )
}

/// A button that asks first, in its own place: «Остановить» → «Продолжить» · «Остановить».
function Question({ open, title, icon, danger = false, onAsk, onKeep, onConfirm }: { open: boolean; title: string; icon: ReactNode; danger?: boolean; onAsk: () => void; onKeep: () => void; onConfirm: () => void }) {
  const style = 'mini__btn ' + (danger ? 'mini__btn--stop' : 'mini__btn--primary')
  if (!open) {
    return (
      <button className={style} onClick={onAsk}>
        {icon}
        {title}
      </button>
    )
  }
  return (
    <>
      <button className="mini__btn" onClick={onKeep}>
        {t('Continue')}
      </button>
      <button className={style} onClick={onConfirm}>
        {icon}
        {title}
      </button>
    </>
  )
}
