// Texts of the History page (MacHistoryFormat): days, time ranges, counts.
import { plural } from '@shared/i18n'
import { DurationText } from '@core/durationText'
import { formatDate } from '@core/localization'
import { formatTime } from '../model'
import { recordDuration, rowEnd, type HistoryRow } from './logic'

function capitalized(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1)
}

/// "Пт, 2 окт." / "Fri, Oct 2" (the year is added for older entries).
export function dayText(ms: number, now = Date.now()): string {
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear()
  return capitalized(formatDate(ms, sameYear ? 'EEdMMM' : 'EEdMMMyyyy'))
}

/// "Пт, 2 окт., 18:36" / "Fri, Oct 2, 6:36 PM": the table's date.
export function dateText(ms: number): string {
  return `${dayText(ms)}, ${formatTime(ms)}`
}

/// "2 окт." / "Oct 2".
export function dayMonth(ms: number): string {
  return formatDate(ms, 'dMMM')
}

/// "19:12–19:30" (or just the start while a recording's length is unknown).
export function timeRange(row: HistoryRow): string {
  const end = rowEnd(row)
  const start = formatTime(row.date)
  return end === null ? start : `${start}–${formatTime(end)}`
}

/// "Пт, 2 окт. · 18:36–19:04 · 28 мин": the line under the inspector's title (a recording's length is in its «Видео»).
export function whenText(row: HistoryRow): string {
  const parts = [dayText(row.date), timeRange(row)]
  if (row.record) parts.push(DurationText.short(Math.max(60, Math.round(recordDuration(row.record) / 60) * 60)))
  return parts.join(' · ')
}

/// "1 фальстарт", "3 фальстарта" / "1 false start", "3 false starts".
export function falseStartsText(n: number): string {
  return plural(n, ['%d false start', '%d false starts'], ['%d фальстарт', '%d фальстарта', '%d фальстартов'])
}

/// "1 тренировка", "11 тренировок" / "1 training", "11 trainings".
export function trainingsText(n: number): string {
  return plural(n, ['%d training', '%d trainings'], ['%d тренировка', '%d тренировки', '%d тренировок'])
}

/// Accusative for «Удалить 1 тренировку».
export function trainingsAccusative(n: number): string {
  return plural(n, ['%d training', '%d trainings'], ['%d тренировку', '%d тренировки', '%d тренировок'])
}

/// "1 запись", "3 записи" / "1 recording", "3 recordings".
export function recordingsText(n: number): string {
  return plural(n, ['%d recording', '%d recordings'], ['%d запись', '%d записи', '%d записей'])
}
