/// The contract between the UI (renderer) and the backend (Electron main process today; a small Node server
/// next to go2rtc in a web build). The UI never touches files, go2rtc's process or the network beyond the
/// camera player: it gets `AppState` snapshots and calls `BackendMethods` through `window.wp.call`.
import type { Settings } from './settings'
import type { UpdatesState } from './updates'

/// Core types travel as plain JSON (dates as epoch milliseconds, durations in seconds).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
export type TrainingPlanJSON = Json
export type SessionSnapshotJSON = Json
export type TrainingRecordJSON = Json

export type Go2RTCStatusKind = 'idle' | 'starting' | 'running' | 'failed' | 'unavailable'

export interface ServerInfo {
  /// http://127.0.0.1:11984/ for the bundled go2rtc, the user's server otherwise.
  baseURL: string
  /// Basic auth is added by the backend (header rewriting); the UI never sees the password.
  hasCredentials: boolean
}

export interface RecordingClip {
  fileName: string
  /// Epoch ms.
  date: number
  size: number
}

export type XiaomiQuality = 'auto' | '1' | '2' | '3'

/// A recording whose parts a crash left unjoined in `Recordings/.parts`, being put back together now
/// (`AppBackend.recoverLeftoverParts`): «Восстанавливаем видео · 42 %».
export interface PartsRecovery {
  fileName: string
  /// When it was recorded (its first part began), epoch ms: «Восстанавливаем видео от 24 нояб. · 42 %».
  date: number
  /// 0…1.
  fraction: number
  /// How many files it is put back together from, the first one included.
  parts: number
  /// Seconds left, once the pace is clear; null before.
  remaining: number | null
}

/// What the last recovery of a crash's parts came to: the note by «История», only the outcome — «Видео от 24 нояб.
/// восстановлено» [Открыть] or «Не удалось восстановить видео от 24 нояб.» [Показать в проводнике] (lab
/// `Design/parts-recovery-lab`, variant B).
export interface PartsRecoveryNotice {
  id: number
  /// The recording's main file.
  fileName: string
  /// When it was recorded (its first part began), epoch ms.
  date: number
  /// False: a part with video could not be read (it stays in `.parts`), or the video could not be written.
  succeeded: boolean
}

export interface PairingRequest {
  id: string
  deviceName: string
  /// From the iPhone's hello ("iphone", "iPhone 16"); missing from older builds.
  platform?: string | null
  model?: string | null
  /// The device id is a paired one, but it could not prove the pairing (see SyncHostView in main/sync/host.ts).
  wasPaired?: boolean
}

export interface PairedDeviceInfo {
  id: string
  name: string
  platform?: string | null
  model?: string | null
  /// Epoch ms of the last connection.
  lastSeen?: number | null
  connected?: boolean
}

export type PanTiltDirection = 'left' | 'right' | 'up' | 'down'

export interface CameraModeOptionJSON {
  [key: string]: Json
}

export interface AppState {
  ready: boolean
  version: string
  platform: string
  /// The OS regional format ("ru-RU", "en-US"): 24-hour clock, date order.
  systemLocale: string
  settings: Settings
  go2rtc: { status: Go2RTCStatusKind; message: string | null; version: string | null; port: number; lanEnabled: boolean }
  /// go2rtc the player talks to (null: no camera configured).
  server: ServerInfo | null
  session: SessionSnapshotJSON | null
  /// «Фальстарт» just pressed on this computer: until the break it led to is over it can be undone
  /// (`session.undoFalseStart`). `pressedAt`: epoch ms.
  falseStartUndo: { exitNumber: number; pressedAt: number } | null
  pendingPlan: TrainingPlanJSON | null
  pendingOriginal: TrainingPlanJSON | null
  recording: {
    /// When the recording in progress started (its first part), epoch ms.
    since: number | null
    /// The camera stream broke off: waiting for it to write the next part.
    resuming: boolean
  }
  lastRecord: TrainingRecordJSON | null
  lastClip: RecordingClip | null
  /// Bumped whenever history or clips change; the UI fetches them with `history.list`.
  historyRevision: number
  /// Recordings being joined/finalized right now (file names), those being recovered too.
  finalizing: string[]
  /// Recordings a crash left in parts, being put back together now.
  recovering: PartsRecovery[]
  /// The note about the last recovery, until it is dismissed (`state.dismissPartsRecovery`).
  partsRecovery: PartsRecoveryNotice | null
  camera: {
    xiaomiQuality: XiaomiQuality | null
    xiaomiSource: string | null
    videoSize: { width: number; height: number } | null
    /// Bumped when every player must reconnect (quality changed, go2rtc restarted).
    playerGeneration: number
  }
  cameraModes: Json
  sync: {
    enabled: boolean
    connectedDevices: string[]
    /// The same iPhones with their ids; `viewOnly`: another one runs the training.
    linked: { id: string; name: string; model: string | null; viewOnly: boolean }[]
    /// The main iPhone's name while its link is down and the others wait for it.
    awayMain: string | null
    pairedDevices: PairedDeviceInfo[]
    pairingRequests: PairingRequest[]
    error: string | null
    /// The name iPhones see (Bonjour, `welcome.hostName`).
    hostName?: string
  }
  errorMessage: string | null
  /// The app installed from GitHub updates itself (src/main/updater.ts); null where there is no updater (the web).
  updates: UpdatesState | null
  /// Paths for "Show in Explorer" texts.
  paths: { documents: string; recordings: string; sessions: string; logs: string }
}

export interface HistoryList {
  records: TrainingRecordJSON[]
  clips: RecordingClip[]
  /// Recordings put back together after a crash: file name → how many parts («Части: 13, восстановлено после сбоя»).
  recoveredParts?: Record<string, number>
}

/// Methods the UI may call. Arguments and results are JSON.
export interface Go2RTCFetchRequest {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string | Uint8Array
}

export interface Go2RTCFetchResponse {
  status: number
  statusText: string
  headers: Record<string, string>
  body: Uint8Array
}

/// Methods the UI may call. Arguments and results are structured-clone data.
export interface BackendMethods {
  'settings.update'(patch: Partial<Settings>): void
  'session.start'(plan: TrainingPlanJSON): void
  /** A button press; `startOpenExit` is «Ещё выход» after the last exit (on the iPhone a plan edit and «Вышли»). */
  'session.command'(command: 'startExit' | 'markBehindDoor' | 'endExit' | 'resetExit' | 'startOpenExit' | 'finish'): void
  /** «Отменить фальстарт»: right after the press back outside, later the exit ended normally at the press. */
  'session.undoFalseStart'(): void
  'session.abandon'(): void
  /** The running session's schedule, edited (false: it drops exits already done or the current one). */
  'session.updatePlan'(plan: TrainingPlanJSON, options?: { quiet?: boolean; changesSince?: TrainingPlanJSON | null }): boolean
  'pending.set'(plan: TrainingPlanJSON | null, keepOriginal?: boolean): void
  'recording.toggle'(): void
  'recording.start'(): void
  'recording.stop'(): void
  'history.list'(): HistoryList
  'history.delete'(recordId: string, includingRecording: boolean): void
  'history.deleteClip'(fileName: string): void
  'history.deleteAll'(): void
  'history.logText'(recordId: string): string
  'history.finalize'(fileName: string): void
  'state.dismissLastRecord'(): void
  'state.dismissLastClip'(): void
  'state.dismissError'(): void
  'state.dismissPartsRecovery'(id: number): void
  'camera.setQuality'(quality: XiaomiQuality): void
  'camera.reportVideoSize'(width: number, height: number): void
  'camera.reconnect'(): void
  'camera.refresh'(): void
  'camera.setMode'(key: string, value: boolean | number): void
  /** One step of the main camera's motor; a failure's words for the pad, null when it was sent. */
  'camera.turn'(direction: PanTiltDirection): string | null
  'camera.continueWithout'(): void
  'go2rtc.restart'(): void
  /// A go2rtc API request made by the backend (the UI's Go2RTCClient uses it as its `fetch`).
  'go2rtc.fetch'(request: Go2RTCFetchRequest): Go2RTCFetchResponse
  'xiaomi.logout'(accountID: string): void
  /// The chosen camera: stream name, title, Xiaomi account and region.
  'streams.select'(patch: Partial<Settings>): void
  'sync.setEnabled'(enabled: boolean): void
  'sync.respond'(requestId: string, allow: boolean): void
  'sync.forget'(deviceId: string): void
  /** «Сделать основным»: this linked iPhone runs the training, the others only watch. */
  'sync.makeMain'(deviceId: string): void
  /** `parts`: the parts a recovery could not take (`name`: the recording), selected in `Recordings\.parts`. */
  'shell.showItem'(kind: 'recordings' | 'sessions' | 'logs' | 'documents' | 'recording' | 'log' | 'go2rtcConfig' | 'parts', name?: string): void
  'shell.openExternal'(url: string): void
  'shell.openFile'(fileName: string): void
  /// Windows: «Разрешить взаимодействие с приложением через брандмауэр».
  'shell.openFirewall'(): void
  /// Puts the (finalized) recording on the clipboard as a file, ready to paste into a messenger.
  'shell.copyFile'(fileName: string): void
  'clipboard.readText'(): string
  'clipboard.writeText'(text: string): void
  'app.legal'(kind: 'privacy' | 'licenses'): string
  'app.diagnostics'(): Json
  'app.openLogFile'(): void
  'recordings.size'(): { files: number; bytes: number }
  /// «Проверить сейчас»: whether a newer version was found, and the newest one on GitHub.
  'updates.check'(): { found: boolean; newest: string | null }
  /// «Перезапустить» / «Загрузить и установить».
  'updates.install'(): void
  /// Brings the main window back (from the compact strip).
  'window.restore'(): void
}

export type MethodName = keyof BackendMethods
export type MethodArgs<M extends MethodName> = Parameters<BackendMethods[M]>
export type MethodResult<M extends MethodName> = ReturnType<BackendMethods[M]>

/// What the preload script exposes as `window.wp` (and a web build implements over WebSocket/HTTP).
export interface PlatformBridge {
  platform: string
  call<M extends MethodName>(method: M, ...args: MethodArgs<M>): Promise<Awaited<MethodResult<M>>>
  onState(listener: (state: AppState) => void): () => void
  /// Log lines from the player go to the backend's log file.
  log(line: string): void
  /// URL of a user file the <video>/<img> elements can load (range requests supported).
  mediaURL(kind: 'recordings' | 'thumbnails', fileName: string): string
}

declare global {
  interface Window {
    wp: PlatformBridge
  }
}
