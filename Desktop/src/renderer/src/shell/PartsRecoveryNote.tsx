import { useEffect } from 'react'
import { t } from '@shared/i18n'
import type { PartsRecoveryNotice } from '@shared/api'
import { call, ui } from '../store'
import { CheckIcon, WarningIcon } from '../ui/icons'
import { Button } from '../ui/kit'
import { noticeTitle } from '../history/recovery'

/// How long the note stays when nobody answers it (the Mac's popover: 30 s).
const NOTE_SECONDS = 30

/// The note by «История» when a crash's parts went back into their video (`AppBackend.recoverLeftoverParts`): only the
/// outcome — «Видео от 24 нояб. восстановлено» with «Открыть», or «Не удалось восстановить видео от 24 нояб.» with the
/// parts it could not take in Explorer (lab `Design/parts-recovery-lab`, variant B; the Mac's `PartsRecoveryPopover`).
export function PartsRecoveryNote({ notice }: { notice: PartsRecoveryNotice }) {
  useEffect(() => {
    const timer = window.setTimeout(() => dismissPartsRecovery(notice.id), NOTE_SECONDS * 1000)
    return () => window.clearTimeout(timer)
  }, [notice.id])

  return (
    <div className="recnote">
      <span className={'recnote__icon' + (notice.succeeded ? '' : ' recnote__icon--warning')}>{notice.succeeded ? <CheckIcon /> : <WarningIcon />}</span>
      <div className="recnote__body">
        <div className="recnote__title">{noticeTitle(notice)}</div>
        <div className="recnote__buttons">
          {notice.succeeded ? (
            <Button variant="primary" onClick={() => void openRecording(notice)}>
              {t('Open')}
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={() => {
                void call('shell.showItem', 'parts', notice.fileName)
                dismissPartsRecovery(notice.id)
              }}
            >
              {t('Show in Explorer')}
            </Button>
          )}
          <Button onClick={() => dismissPartsRecovery(notice.id)}>{t('Got It')}</Button>
        </div>
      </div>
    </div>
  )
}

export function dismissPartsRecovery(id: number): void {
  void call('state.dismissPartsRecovery', id)
}

/// «Открыть»: the history at the training that recorded it, or at the recording itself.
async function openRecording(notice: PartsRecoveryNotice): Promise<void> {
  dismissPartsRecovery(notice.id)
  const list = await call('history.list')
  const record = (list?.records as { id: string; recordingFileName?: string | null }[] | undefined)?.find((item) => item.recordingFileName === notice.fileName)
  ui.set({ route: 'history', historySelection: record ? { kind: 'record', id: record.id } : { kind: 'clip', id: notice.fileName } })
}
