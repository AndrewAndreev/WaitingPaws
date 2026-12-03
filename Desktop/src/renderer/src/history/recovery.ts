// How the recovery of a recording a crash left in parts (`AppBackend.recoverLeftoverParts`) reads in the UI — the
// Mac's `PreparationText` for it (lab `Design/parts-recovery-lab`, variant B).
import { useMemo } from 'react'
import { DurationText } from '@core/durationText'
import { language, t } from '@shared/i18n'
import type { PartsRecovery, PartsRecoveryNotice } from '@shared/api'
import { useStore } from '../store'
import { dayMonth } from './format'

/// «42 %» / "42%".
export function percentText(fraction: number): string {
  return new Intl.NumberFormat(language() === 'ru' ? 'ru-RU' : 'en-US', { style: 'percent', maximumFractionDigits: 0 }).format(fraction)
}

/// «Восстанавливаем видео · 42 %»; «Восстанавливаем видео…» until the first step is done.
export function recoveryTitle(recovery: PartsRecovery): string {
  return recovery.fraction > 0 ? t('Recovering video · %@', percentText(recovery.fraction)) : t('Recovering video…')
}

/// The «История» button's tooltip meanwhile: «Восстанавливаем видео от 24 нояб. · 42 %».
export function recoveryHelp(recovery: PartsRecovery): string {
  const day = dayMonth(recovery.date)
  return recovery.fraction > 0 ? t('Recovering the video from %@ · %@', day, percentText(recovery.fraction)) : t('Recovering the video from %@…', day)
}

/// «ещё ≈ 6 мин», «ещё ≈ 40 с»; null until the pace is clear.
export function remainingText(recovery: PartsRecovery): string | null {
  const seconds = recovery.remaining
  if (seconds === null) return null
  const rounded = seconds < 60 ? Math.max(10, Math.round(seconds / 10) * 10) : Math.round(seconds / 60) * 60
  return t('≈ %@ left', DurationText.short(rounded))
}

/// Only the outcome: «Видео от 24 нояб. восстановлено», «Не удалось восстановить видео от 24 нояб.».
export function noticeTitle(notice: PartsRecoveryNotice): string {
  const day = dayMonth(notice.date)
  return notice.succeeded ? t('Video from %@ recovered', day) : t('Couldn’t recover the video from %@', day)
}

/// The recordings being recovered now, by file name. Only a change of what is shown (a whole percent) renders again:
/// the state comes many times a second during a training.
export function useRecoveries(): ReadonlyMap<string, PartsRecovery> {
  const key = useStore((store) =>
    (store.app?.recovering ?? [])
      .map((item) => [item.fileName, item.date, Math.floor(item.fraction * 100), item.parts, item.remaining === null ? '' : Math.round(item.remaining / 10)].join('\t'))
      .join('\n'),
  )
  return useMemo(() => {
    const items = useStore.getState().app?.recovering ?? []
    return new Map(items.map((item) => [item.fileName, item]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
}
