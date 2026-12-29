import { t } from '@shared/i18n'
import { PlanParser } from '@core/planParser'
import { TrainingPlan } from '@core/models'
import { SessionPhase, type TrainingSessionSnapshot } from '@core/trainingSession'
import type { AppState } from '@shared/api'
import { isConfigured, isRecording } from './model'
import { call, toast, ui } from './store'
import { canFalseStartNow } from './training/live'

/// What menus, keys, the title bar and the panels do — the Mac app's `MacUIState`.

/// Ctrl+R and REC: a start right away, a stop after the question (`GlobalDialogs`).
export function toggleRecording(app: AppState): void {
  if (isRecording(app)) ui.set({ confirmStopRecording: true })
  else void call('recording.toggle')
}

/// Ctrl+Shift+V: parse the trainer's message from the clipboard and show how it was read.
export async function pasteSchedule(text?: string): Promise<void> {
  const app = ui.get().app
  if (!app || app.session) return
  const source = text ?? (await call('clipboard.readText')) ?? ''
  if (!source.trim()) {
    toast({ title: t('There’s no text on the clipboard. Copy the trainer’s message and try again.'), kind: 'warning' })
    return
  }
  const plan = PlanParser.parse(source)
  if (!TrainingPlan.isValid(plan)) {
    toast({ title: t('No exits found in the copied text (“Exit 1 - 30 seconds”).'), kind: 'warning' })
    return
  }
  await call('pending.set', plan)
  ui.set({ reviewingPlan: true, route: 'training', cameraOnly: false })
}

/// «Начать тренировку и запись» when the start starts the recording too (the setting is on and there is a camera).
export function startTitle(app: AppState): string {
  return app.settings.autoRecord && isConfigured(app.settings) ? t('Start Training & Recording') : t('Start Training')
}

/// Ctrl+Enter
export async function startPending(): Promise<void> {
  const app = ui.get().app
  if (!app?.pendingPlan || app.session) return
  await call('session.start', TrainingPlan.renumbered(app.pendingPlan))
  ui.set({ reviewingPlan: false })
}

/// Space: the one obvious next step of the running session — «Вышли», «Вернулись» (or «Завершить» in the last break).
export async function primaryStep(): Promise<void> {
  const app = ui.get().app
  const session = app?.session as TrainingSessionSnapshot | null | undefined
  if (!session) {
    await startPending()
    return
  }
  const phase = session.phase
  if (phase.kind === 'away') return void call('session.command', 'endExit')
  if (SessionPhase.canGoOutside(phase)) return void call('session.command', 'markBehindDoor')
  // The training and its recording end only after «Завершить тренировку?», as on the Mac and the iPhone.
  if (phase.kind === 'breakTime') ui.set({ confirmFinish: true })
}

/// Backspace: false start — outside (within the schedule's «в первые 20 секунд», when it says so), or in a break when
/// the dog went to the door before «Вышли».
export function falseStart(): void {
  const session = ui.get().app?.session as TrainingSessionSnapshot | null | undefined
  if (!session || !canFalseStartNow(session, Date.now())) return
  void call('session.command', 'resetExit')
}

/// Ctrl+Z: the last «Фальстарт» taken back, all through the break it led to (the Mac's menu item).
export function undoFalseStart(): void {
  if (ui.get().app?.falseStartUndo) void call('session.undoFalseStart')
}

/// Ctrl+Shift+F, Esc: the picture on the whole page and back (only before a training).
export function toggleCameraOnly(app: AppState): void {
  if (app.session || isRecording(app) || !isConfigured(app.settings)) return
  ui.set({ cameraOnly: !ui.get().cameraOnly, route: 'training' })
}

export function primaryStepTitle(session: TrainingSessionSnapshot | null): string {
  if (!session) return t('Start Training')
  const phase = session.phase
  if (phase.kind === 'finished') return t('Done')
  if (phase.kind === 'away') return t('Back Inside')
  return SessionPhase.canGoOutside(phase) ? t('Outside|step') : t('Finish')
}
