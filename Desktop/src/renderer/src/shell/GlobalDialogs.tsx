import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { TrainingRecord } from '@core/sessionLog'
import type { RecordingClip } from '@shared/api'
import { call, callStrict, toast, ui, useApp, useStore } from '../store'
import { isRecording } from '../model'
import { ClipIcon, CopyIcon, ErrorIcon, FolderIcon, HistoryIcon, PhoneIcon, WarningIcon } from '../ui/icons'
import { Button, Dialog, InfoBar } from '../ui/kit'
import { PlanReviewDialog, SessionPlanDialog } from '../plan/PlanReviewDialog'
import { CameraPickerDialog } from '../onboarding/CameraPickerDialog'
import { XiaomiSignInDialog } from '../onboarding/XiaomiSignInDialog'
import { ServerSetupDialog } from '../onboarding/ServerSetupDialog'
import { formatBytes } from '../format'
import { SummaryDialog } from './SummaryDialog'

/// Dialogs that can open over any page: finishing, errors, the summary after a training, a saved clip, an iPhone
/// asking to pair, the schedule review, the camera picker and the Xiaomi sign-in.
/// Button order follows Windows: the action first (accent = Enter), Cancel last (Esc).
export function GlobalDialogs() {
  const app = useApp()
  const confirmFinish = useStore((store) => store.confirmFinish)
  const confirmStopRecording = useStore((store) => store.confirmStopRecording)
  const reviewingPlan = useStore((store) => store.reviewingPlan)
  const editingSessionPlan = useStore((store) => store.editingSessionPlan)
  const showCameraPicker = useStore((store) => store.showCameraPicker)
  const showXiaomiSignIn = useStore((store) => store.showXiaomiSignIn)
  const showServerSetup = useStore((store) => store.showServerSetup)
  const request = app.sync.pairingRequests[0]
  return (
    <>
      <Dialog
        open={confirmFinish && app.session !== null}
        onOpenChange={(open) => ui.set({ confirmFinish: open })}
        title={t('Finish Training?')}
        description={t('Recording will stop; the log and video will be saved to History.')}
        hideClose
        width={580}
        footer={
          <>
            <Button
              variant="danger"
              onClick={() => {
                ui.set({ confirmFinish: false })
                void call('session.abandon')
              }}
            >
              {t('Cancel Without Saving')}
            </Button>
            <span className="spacer" />
            <Button onClick={() => ui.set({ confirmFinish: false })}>{t('Continue')}</Button>
            <Button
              variant="primary"
              autoFocus
              onClick={() => {
                ui.set({ confirmFinish: false })
                void call('session.command', 'finish')
              }}
            >
              {t('Finish and Save')}
            </Button>
          </>
        }
      />

      {/* Enter keeps the recording going: a stop needs its own click. Gone when it stopped elsewhere. */}
      <Dialog
        open={confirmStopRecording && isRecording(app)}
        onOpenChange={(open) => ui.set({ confirmStopRecording: open })}
        title={t('Stop recording?')}
        description={app.session ? t('The training goes on without video. What has been recorded so far will be kept.') : t('The video will be saved to History.')}
        hideClose
        width={460}
        footer={
          <>
            <Button
              variant="danger"
              onClick={() => {
                ui.set({ confirmStopRecording: false })
                void call('recording.stop')
              }}
            >
              {t('Stop Recording')}
            </Button>
            <span className="spacer" />
            <Button variant="primary" autoFocus onClick={() => ui.set({ confirmStopRecording: false })}>
              {t('Keep Recording')}
            </Button>
          </>
        }
      />

      <Dialog
        open={app.errorMessage !== null}
        onOpenChange={(open) => !open && void call('state.dismissError')}
        icon={<ErrorIcon style={{ color: 'var(--danger)', width: 24, height: 24, marginTop: 2 }} />}
        title={t('Error')}
        description={app.errorMessage ?? ''}
        width={440}
        hideClose
        footer={
          <Button variant="primary" autoFocus onClick={() => void call('state.dismissError')}>
            {t('OK')}
          </Button>
        }
      />

      {request && (
        <Dialog
          open
          onOpenChange={(open) => !open && void call('sync.respond', request.id, false)}
          icon={<PhoneIcon style={{ color: 'var(--info)', width: 24, height: 24, marginTop: 2 }} />}
          title={t('“%@” wants to connect', request.model && request.model !== request.deviceName ? `${request.deviceName} (${request.model})` : request.deviceName)}
          description={t('The iPhone will see the camera and can run the training on this computer. Allow only your own devices.')}
          hideClose
          width={460}
          footer={
            // A known iPhone that could not prove its pairing may be another device posing as it: declining is the
            // default then.
            <>
              <Button variant={request.wasPaired ? 'primary' : 'default'} autoFocus={request.wasPaired} onClick={() => void call('sync.respond', request.id, false)}>
                {t('Decline')}
              </Button>
              <Button variant={request.wasPaired ? 'default' : 'primary'} onClick={() => void call('sync.respond', request.id, true)}>
                {t('Allow')}
              </Button>
            </>
          }
        >
          {request.wasPaired ? (
            <InfoBar kind="warning" icon={<WarningIcon style={{ color: 'var(--warning)', flex: 'none' }} />}>
              {t('This iPhone was linked before but couldn’t confirm it. If it wasn’t forgotten on the iPhone, choose Decline.')}
            </InfoBar>
          ) : undefined}
        </Dialog>
      )}

      {app.lastRecord && !app.session && <SummaryDialog record={app.lastRecord as TrainingRecord} />}
      {app.lastClip && !app.session && !app.lastRecord && <ClipSavedDialog clip={app.lastClip} />}
      {reviewingPlan && app.pendingPlan && !app.session && <PlanReviewDialog />}
      {editingSessionPlan && app.session && <SessionPlanDialog />}
      {showCameraPicker && <CameraPickerDialog onClose={() => ui.set({ showCameraPicker: false })} />}
      {showXiaomiSignIn && <XiaomiSignInDialog onClose={() => ui.set({ showXiaomiSignIn: false })} />}
      {showServerSetup && <ServerSetupDialog onClose={() => ui.set({ showServerSetup: false })} />}
    </>
  )
}

function ClipSavedDialog({ clip }: { clip: RecordingClip }) {
  const app = useApp()
  const close = () => void call('state.dismissLastClip')
  const finalizing = app.finalizing.includes(clip.fileName)
  const [size, setSize] = useState(clip.size)
  useEffect(() => {
    if (!finalizing) void call('history.list').then((list) => setSize(list?.clips.find((item) => item.fileName === clip.fileName)?.size ?? clip.size))
  }, [finalizing, clip])
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      icon={<ClipIcon style={{ color: 'var(--danger)', width: 24, height: 24, marginTop: 2 }} />}
      title={t('Recording Saved')}
      description={t('The video without a training is in History.')}
      width={480}
      footer={
        <>
          <Button
            icon={<HistoryIcon />}
            onClick={() => {
              ui.set({ route: 'history', historySelection: { kind: 'clip', id: clip.fileName } })
              close()
            }}
          >
            {t('History')}
          </Button>
          <Button variant="primary" autoFocus onClick={close}>
            {t('Done')}
          </Button>
        </>
      }
    >
      <div className="file-row file-row--stacked">
        <div className="row">
          <ClipIcon style={{ color: 'var(--text-secondary)', flex: 'none' }} />
          <div className="grow">
            <div className="ellipsis">{clip.fileName}</div>
            <div className="faint" style={{ fontSize: 12 }}>
              {finalizing ? t('preparing…') : formatBytes(size)}
            </div>
          </div>
        </div>
        <div className="row">
        <Button
          size="sm"
          icon={<CopyIcon />}
          disabled={finalizing}
          onClick={() => {
            callStrict('shell.copyFile', clip.fileName).then(
              () => toast({ title: t('Video copied — paste it into a messenger or a folder'), kind: 'success' }),
              (error: Error) => toast({ title: error.message, kind: 'danger' }),
            )
          }}
        >
          {t('Copy File')}
        </Button>
        <Button size="sm" icon={<FolderIcon />} onClick={() => void call('shell.showItem', 'recording', clip.fileName)}>
          {t('Show in Explorer')}
        </Button>
        </div>
      </div>
    </Dialog>
  )
}
