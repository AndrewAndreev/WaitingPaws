import { app, BrowserWindow, ipcMain, Menu, nativeTheme, powerSaveBlocker, screen, session, shell, type WebContents } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { release } from 'node:os'
import { argValue, isUIPreview, paths } from './paths'
import { startLog, write as log } from './log'
import { SettingsStore } from './settings'
import { handleMediaScheme, registerMediaScheme } from './media-protocol'
import { AppBackend } from './backend'
import { MediaFinalizer } from './finalizer'
import type { ThemePreference } from '@shared/settings'
import { appVersion } from './version'

/// Waiting Paws for Windows: one window (training, history and settings are pages of it), the bundled go2rtc as a
/// child process, recordings finalized in a hidden window. See Desktop/README.md.

registerMediaScheme()
app.setAppUserModelId('su.comrade.waitingpaws')

// A separate data folder is a separate instance (and keeps Chromium's profile apart too).
if (argValue('data-dir')) app.setPath('userData', join(argValue('data-dir')!, 'AppData'))

if (!app.requestSingleInstanceLock() && !isUIPreview && !argValue('data-dir')) {
  app.quit()
} else {
  void start()
}

let mainWindow: BrowserWindow | null = null
let miniWindow: BrowserWindow | null = null
let backend: AppBackend | null = null

/// Windows 11 22H2+ (build 22621) draws Mica behind the window; earlier systems get a solid background.
const supportsMica =
  process.platform === 'win32' && Number(release().split('.')[2] ?? 0) >= 22621 && !process.argv.some((arg) => arg.startsWith('--capture='))

function load(window: BrowserWindow, page: 'index' | 'media', hash?: string): Promise<void> {
  const devServer = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && devServer) return window.loadURL(`${devServer}/${page}.html${hash ? '#' + hash : ''}`)
  return window.loadFile(join(__dirname, `../renderer/${page}.html`), hash ? { hash } : undefined)
}

/// The development server's pages (`npm run dev`); none in a packaged build.
function isDevServerURL(url: string): boolean {
  const devServer = process.env.ELECTRON_RENDERER_URL
  return !app.isPackaged && !!devServer && url.startsWith(devServer)
}

/// Every page the app opens: no navigating away from the app's own pages, no new windows (the main window opens
/// links in the browser instead, see `createWindow`).
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event, url) => {
    if (!isDevServerURL(url)) event.preventDefault()
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

/// Only the app's own windows may call the backend (the main window and the compact strip, not the media window).
function isAppWindow(sender: WebContents): boolean {
  return [mainWindow, miniWindow].some((window) => window && !window.isDestroyed() && window.webContents === sender)
}

async function start(): Promise<void> {
  await app.whenReady()
  startLog(paths.logsDirectory)
  log(`[app] Waiting Paws ${appVersion} on ${process.platform} ${release()} (Electron ${process.versions.electron})`)
  Menu.setApplicationMenu(null)
  // No page gets a permission (camera, microphone, notifications…): the app needs none.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))

  const settings = new SettingsStore(paths.settingsFile)
  applyTheme(settings.value.theme)
  settings.onChange((value) => applyTheme(value.theme))

  handleMediaScheme(() => ({
    recordings: join(paths.documentsRoot, 'Recordings'),
    thumbnails: join(paths.cacheDirectory, 'Thumbnails'),
  }))

  const finalizer = new MediaFinalizer(
    () => [paths.documentsRoot, app.getPath('temp')],
    (window) => load(window, 'media'),
    join(__dirname, '../preload/media.js'),
  )
  backend = new AppBackend(settings, finalizer)
  backend.onState((state) => {
    mainWindow?.webContents.send('wp:state', state)
    if (miniWindow && !miniWindow.isDestroyed()) {
      miniWindow.webContents.send('wp:state', state)
      // The strip only makes sense while something runs.
      if (!state.session && state.recording.since === null && !state.recording.resuming) hideMiniPanel()
    }
  })

  installNetworkRules(backend)

  ipcMain.handle('wp:call', (event, method: string, args: unknown[]) => {
    if (!isAppWindow(event.sender)) throw new Error('not allowed')
    if (method === 'window.restore') return restoreMainWindow()
    return backend!.call(method, args)
  })
  ipcMain.on('wp:subscribe', (event) => {
    if (isAppWindow(event.sender)) event.sender.send('wp:state', backend!.state())
  })
  // Log lines from the app's windows and the media window only.
  ipcMain.on('wp:log', (event, line: string) => {
    if (isAppWindow(event.sender) || finalizer.isMediaSender(event.sender)) log(String(line))
  })

  createWindow()
  await backend.start()

  // Keep the computer awake while a training or a recording runs.
  let blocker: number | null = null
  backend.onState((state) => {
    const busy = state.settings.keepAwake && (state.session !== null || state.recording.since !== null || state.recording.resuming)
    if (busy && blocker === null) blocker = powerSaveBlocker.start('prevent-display-sleep')
    if (!busy && blocker !== null) {
      powerSaveBlocker.stop(blocker)
      blocker = null
    }
  })

  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
  app.on('window-all-closed', () => app.quit())
  let quitting = false
  app.on('before-quit', (event) => {
    if (quitting || !backend) return
    event.preventDefault()
    quitting = true
    void backend.shutdown().finally(() => {
      finalizer.dispose()
      app.quit()
    })
  })
}

function applyTheme(theme: ThemePreference): void {
  nativeTheme.themeSource = theme
  updateTitleBarOverlay()
}

function titleBarOverlay(): Electron.TitleBarOverlay {
  const dark = nativeTheme.shouldUseDarkColors
  return { color: '#00000000', symbolColor: dark ? '#ffffff' : '#1b1a1a', height: 48 }
}

function updateTitleBarOverlay(): void {
  if (mainWindow && !mainWindow.isDestroyed() && process.platform === 'win32') mainWindow.setTitleBarOverlay(titleBarOverlay())
}
nativeTheme.on('updated', updateTitleBarOverlay)

interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

function loadWindowState(): WindowState {
  try {
    const state = JSON.parse(readFileSync(join(paths.userData, 'window.json'), 'utf8')) as WindowState
    // Only if it is still on a connected display.
    const visible = screen.getAllDisplays().some((display) => {
      const area = display.workArea
      return state.x !== undefined && state.y !== undefined && state.x < area.x + area.width - 100 && state.x + state.width > area.x + 100 && state.y >= area.y - 20 && state.y < area.y + area.height - 100
    })
    return visible ? state : { width: state.width, height: state.height, maximized: state.maximized }
  } catch {
    return { width: 1360, height: 860, maximized: false }
  }
}

function saveWindowState(window: BrowserWindow): void {
  try {
    const bounds = window.getNormalBounds()
    const state: WindowState = { ...bounds, maximized: window.isMaximized() }
    writeFileSync(join(paths.userData, 'window.json'), JSON.stringify(state))
  } catch {
    // Not worth an error.
  }
}

function createWindow(): void {
  const state = loadWindowState()
  const dark = nativeTheme.shouldUseDarkColors
  const window = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: 'Waiting Paws',
    icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(app.getAppPath(), 'resources', 'icon.png'),
    backgroundColor: supportsMica ? '#00000000' : dark ? '#181617' : '#eceaea',
    ...(supportsMica ? { backgroundMaterial: 'mica' as const } : {}),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform !== 'darwin' ? { titleBarOverlay: titleBarOverlay() } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      // Developer tools in development builds only.
      devTools: !app.isPackaged,
      // The camera player must keep reading its WebSocket when the window is covered: a throttled page falls
      // behind and go2rtc drops frames for it (a freeze until the next keyframe).
      backgroundThrottling: false,
      spellcheck: false,
    },
  })
  mainWindow = window
  if (state.maximized) window.maximize()
  window.once('ready-to-show', () => window.show())
  window.on('close', () => saveWindowState(window))
  // Windows shutting down, restarting or signing out: no `before-quit`, and the process may be ended right after
  // this, so the training is saved synchronously here.
  window.on('session-end', () => backend?.saveBeforeSessionEnd())
  window.on('closed', () => {
    mainWindow = null
    hideMiniPanel()
    // The hidden media window would keep `window-all-closed` from firing: closing the main window quits.
    app.quit()
  })
  // Minimized during a training or a recording: the compact strip floats over other windows.
  window.on('minimize', () => {
    const state = backend?.state()
    if (state && (state.session || state.recording.since !== null || state.recording.resuming)) showMiniPanel()
  })
  window.on('restore', () => hideMiniPanel())
  window.on('show', () => hideMiniPanel())
  // Links open in the browser, never inside the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (input.key === 'F11') {
      window.setFullScreen(!window.isFullScreen())
      event.preventDefault()
    } else if (!app.isPackaged && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) {
      window.webContents.toggleDevTools()
      event.preventDefault()
    }
  })
  if (supportsMica) void window.webContents.executeJavaScript(`document.documentElement.classList.add('mica')`).catch(() => undefined)
  window.webContents.on('did-finish-load', () => {
    if (supportsMica) void window.webContents.executeJavaScript(`document.documentElement.classList.add('mica')`).catch(() => undefined)
  })
  void load(window, 'index').then(() => runDebugArguments(window))
}

/// Development helpers for checks and screenshots:
///   --eval=<js>            run in the page once it is loaded (e.g. `__wpUI.set({route:'history'})`)
///   --capture=<file.png>   save a picture of the window after --capture-delay=<ms> (default 4000)
///   --quit-after-capture   then quit
function runDebugArguments(window: BrowserWindow): void {
  const script = argValue('eval')
  const capture = argValue('capture')
  // `--demo-camera=<file.jpg>`: a still picture in the camera's place.
  const picture = argValue('demo-camera')
  if (picture) {
    const data = `data:image/jpeg;base64,${readFileSync(picture).toString('base64')}`
    void window.webContents.executeJavaScript(`__wpUI.set({ demoCamera: ${JSON.stringify(data)} })`).catch((error) => log(`[debug] demo camera: ${error}`))
  }
  const size = argValue('window-size')
  if (size) {
    const [width, height] = size.split('x').map(Number)
    if (width && height) window.setSize(width, height)
  }
  if (script) setTimeout(() => void window.webContents.executeJavaScript(script).catch((error) => log(`[debug] eval: ${error}`)), 1500)
  // `--demo-minimize`: minimize shortly after launch (checks the compact strip without clicks).
  if (process.argv.includes('--demo-minimize')) setTimeout(() => window.minimize(), 2500)
  if (!capture) return
  setTimeout(async () => {
    try {
      const image = await window.webContents.capturePage()
      writeFileSync(capture, image.toPNG())
      log(`[debug] captured ${capture}`)
    } catch (error) {
      log(`[debug] capture failed: ${error}`)
    }
    if (process.argv.includes('--quit-after-capture')) app.quit()
  }, Number(argValue('capture-delay') ?? 4000))
}

function restoreMainWindow(): void {
  hideMiniPanel()
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

/// The Mac app's minimized panel: a capsule at the bottom of the screen with the timer, the next step and «restore».
function showMiniPanel(): void {
  if (miniWindow && !miniWindow.isDestroyed()) return
  const area = screen.getDisplayMatching(mainWindow?.getBounds() ?? screen.getPrimaryDisplay().bounds).workArea
  const width = 780
  const height = 72
  const window = new BrowserWindow({
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y + area.height - height - 24,
    width,
    height,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    title: 'Waiting Paws',
    backgroundColor: '#00000000',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false, devTools: !app.isPackaged },
  })
  window.setAlwaysOnTop(true, 'floating')
  miniWindow = window
  window.once('ready-to-show', () => window.showInactive())
  window.on('closed', () => {
    if (miniWindow === window) miniWindow = null
  })
  void load(window, 'index', 'mini')
  // `--capture-mini=<file.png>`: the strip's picture (checks).
  const capture = argValue('capture-mini')
  if (capture) setTimeout(() => void window.webContents.capturePage().then((image) => writeFileSync(capture, image.toPNG())), 2500)
}

function hideMiniPanel(): void {
  if (miniWindow && !miniWindow.isDestroyed()) miniWindow.destroy()
  miniWindow = null
}

/// The app's own requests to go2rtc: no browser Origin (go2rtc's guard refuses foreign origins, which protects it
/// from web pages in the user's browser, not from us) and Basic auth for a user's server with a password.
function installNetworkRules(backend: AppBackend): void {
  const filter = { urls: ['http://*/*', 'ws://*/*', 'https://*/*', 'wss://*/*'] }
  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const headers = { ...details.requestHeaders }
    const server = backend.serverForRequest(details.url)
    if (server) {
      delete headers.Origin
      delete headers.origin
      if (server.authorization) headers.Authorization = server.authorization
    }
    callback({ requestHeaders: headers })
  })
  session.defaultSession.webRequest.onHeadersReceived(filter, (details, callback) => {
    if (!backend.serverForRequest(details.url)) return callback({})
    const headers = { ...(details.responseHeaders ?? {}) }
    headers['Access-Control-Allow-Origin'] = ['*']
    callback({ responseHeaders: headers })
  })
}
