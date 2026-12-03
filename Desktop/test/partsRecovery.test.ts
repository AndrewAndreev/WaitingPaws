// The parts a crash left unjoined in Recordings/.parts go back into their video at the next launch
// (`AppBackend.recoverLeftoverParts`, the Mac's `recoverLeftoverParts`): at their times from the parts' list, else by
// the files' dates; empty parts dropped; a part that can't be read kept, the failure marked and not retried; one note.
// AppBackend with Electron stubbed out and a fake finalizer over real files.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCoreLanguage } from '@core/index'
import { RecordingParts, type RecordingManifest } from '@core/recordingParts'
import type { AppBackend as Backend } from '../src/main/backend'
import type { MediaFinalizer, RecordingPart } from '../src/main/finalizer'

const shown: string[] = []
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: () => tmpdir(),
    getLocale: () => 'ru-RU',
    getPreferredSystemLanguages: () => ['ru-RU'],
    getSystemLocale: () => 'ru-RU',
  },
  clipboard: {},
  ClipboardItem: class {},
  shell: { showItemInFolder: (path: string) => shown.push(path), openPath: async (path: string) => void shown.push(path) },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: class {},
  ipcMain: { handle: () => undefined, on: () => undefined },
}))

function until(condition: () => boolean, timeout = 4000): Promise<void> {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const check = () => {
      if (condition()) return resolve()
      if (Date.now() - start > timeout) return reject(new Error('timed out'))
      setTimeout(check, 10)
    }
    check()
  })
}

function box(type: string, body: number): Buffer {
  const data = Buffer.alloc(8 + body)
  data.writeUInt32BE(8 + body, 0)
  data.write(type, 4, 'latin1')
  return data
}

/// go2rtc's fragmented MP4: its header, then fragments; `header` only before the camera's first keyframe.
const VIDEO = Buffer.concat([box('ftyp', 16), box('moov', 600), box('moof', 40), box('mdat', 400)])
const HEADER = Buffer.concat([box('ftyp', 16), box('moov', 600)])

const root = mkdtempSync(join(tmpdir(), 'wp-recovery-'))
const recordings = join(root, 'Documents', 'Waiting Paws', 'Recordings')
const parts = join(recordings, '.parts')
const main = '2026-11-24_10-37-zapis.mp4'
const part = (number: number) => RecordingParts.partName(main, number)
const start = Date.UTC(2026, 10, 24, 9, 37)
const at = (seconds: number) => start + seconds * 1000

describe('AppBackend parts recovery', () => {
  let AppBackend: typeof Backend
  let SettingsStore: typeof import('../src/main/settings').SettingsStore
  let backend: Backend
  let writes: { parts: RecordingPart[]; output: string }[]
  /// Parts the fake reader finds no frames in (only go2rtc's header), and those it can't read.
  let headerOnly: Set<string>
  let unreadable: Set<string>
  /// A write finishes when this does.
  let writeDone: Promise<void>
  let needsFinalizing: boolean

  beforeAll(async () => {
    process.argv.push(`--data-dir=${root}`)
    ;({ AppBackend } = await import('../src/main/backend'))
    ;({ SettingsStore } = await import('../src/main/settings'))
  })

  afterAll(() => {
    process.argv = process.argv.filter((arg) => !arg.startsWith('--data-dir='))
    rmSync(root, { recursive: true, force: true })
  })

  beforeEach(() => {
    setCoreLanguage('ru')
    rmSync(recordings, { recursive: true, force: true })
    rmSync(join(root, 'AppData', 'recovered-parts.json'), { force: true })
    mkdirSync(parts, { recursive: true })
    writes = []
    headerOnly = new Set()
    unreadable = new Set()
    writeDone = Promise.resolve()
    needsFinalizing = false
    shown.length = 0
    const finalizer = {
      write: async (list: RecordingPart[], output: string, progress?: (fraction: number) => void) => {
        writes.push({ parts: list, output })
        progress?.(0.42)
        await writeDone
        // As the media window: a part it can't read is left out (`writeRecording`).
        const used = list.filter((item) => !unreadable.has(basename(item.path))).map((item) => item.path)
        writeFileSync(output, 'joined')
        return used
      },
      hasFrames: async (path: string) => {
        if (unreadable.has(basename(path))) throw new Error('moov atom not found')
        return !headerOnly.has(basename(path))
      },
      needsFinalizing: async () => needsFinalizing,
    } as unknown as MediaFinalizer
    backend = new AppBackend(new SettingsStore(join(root, `settings-${Date.now()}.json`)), finalizer)
  })

  afterEach(async () => {
    await backend.shutdown()
  })

  const write = (directory: string, name: string, content: Buffer | string = VIDEO) => writeFileSync(join(directory, name), content)
  const manifest = (value: RecordingManifest) => writeFileSync(join(parts, RecordingParts.manifestName(main)), RecordingParts.encodeManifest(value))
  const readManifest = () => RecordingParts.decodeManifest(readFileSync(join(parts, RecordingParts.manifestName(main)), 'utf8'))
  const leftInParts = () => readdirSync(parts).sort()

  it('puts the parts back at their times from the list, drops the empty ones and says the video is restored', async () => {
    write(recordings, main)
    write(parts, part(2))
    write(parts, part(3), HEADER)
    write(parts, part(4), '')
    headerOnly.add(part(3))
    manifest({
      parts: [
        { file: main, startedAt: start, mediaStartedAt: at(1.2) },
        { file: part(2), startedAt: at(810), mediaStartedAt: at(811.5) },
        { file: part(3), startedAt: at(1500), mediaStartedAt: null },
        { file: part(4), startedAt: at(1510), mediaStartedAt: null },
      ],
      recoveryFailed: null,
    })
    await backend.recoverLeftoverParts()

    expect(writes).toHaveLength(1)
    expect(writes[0].output).toBe(join(recordings, main))
    // The empty ones (no bytes, or only go2rtc's header) never reach the join: nothing in them to lose.
    expect(writes[0].parts.map((item) => basename(item.path))).toEqual([main, part(2)])
    expect(writes[0].parts.map((item) => item.offset)).toEqual([1.2, 811.5])
    expect(leftInParts()).toEqual([])
    expect(readFileSync(join(recordings, main), 'utf8')).toBe('joined')
    const state = backend.state()
    expect(state.partsRecovery).toMatchObject({ fileName: main, date: start, succeeded: true })
    expect(state.recovering).toEqual([])
    expect(state.finalizing).toEqual([])
    // «Части: 2, восстановлено после сбоя» (the parts the video is made of): kept for the history, also after a restart.
    const list = (await backend.call('history.list', [])) as { recoveredParts: Record<string, number> }
    expect(list.recoveredParts).toEqual({ [main]: 2 })
    expect(JSON.parse(readFileSync(join(root, 'AppData', 'recovered-parts.json'), 'utf8'))).toEqual({ [main]: 2 })
    // The note goes once dismissed (an old id leaves a newer note alone).
    await backend.call('state.dismissPartsRecovery', [state.partsRecovery!.id + 1])
    expect(backend.state().partsRecovery).not.toBeNull()
    await backend.call('state.dismissPartsRecovery', [state.partsRecovery!.id])
    expect(backend.state().partsRecovery).toBeNull()
  })

  it('shows the progress meanwhile, and a finalize from the history waits for it', async () => {
    write(recordings, main)
    write(parts, part(2))
    let release = () => {}
    writeDone = new Promise((resolve) => (release = resolve))
    const recovery = backend.recoverLeftoverParts()
    await until(() => writes.length === 1)
    await new Promise((resolve) => setImmediate(resolve))
    expect(backend.state().recovering).toMatchObject([{ fileName: main, fraction: 0.42, parts: 2 }])
    expect(backend.state().finalizing).toEqual([main])
    expect(backend.hasWorkBeforeQuit).toBe(true)
    let finalized = false
    const finalize = backend.call('history.finalize', [main]).then(() => (finalized = true))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(finalized).toBe(false)
    release()
    await recovery
    await finalize
    expect(writes).toHaveLength(1)
    expect(backend.state().recovering).toEqual([])
  })

  it('waits for a finalize the history began before the recovery was queued, instead of joining over it', async () => {
    write(recordings, main)
    write(parts, part(2))
    needsFinalizing = true
    let release = () => {}
    writeDone = new Promise((resolve) => (release = resolve))
    const finalize = backend.call('history.finalize', [main])
    await until(() => writes.length === 1)
    const recovery = backend.recoverLeftoverParts()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(writes).toHaveLength(1)
    release()
    await Promise.all([finalize, recovery])
    expect(writes.map((item) => item.parts.length)).toEqual([1, 2])
    expect(backend.state().partsRecovery?.succeeded).toBe(true)
  })

  it('places the parts by the files’ dates without a list', async () => {
    write(recordings, main)
    await new Promise((resolve) => setTimeout(resolve, 30))
    write(parts, part(2))
    await new Promise((resolve) => setTimeout(resolve, 30))
    write(parts, part(10))
    await backend.recoverLeftoverParts()
    expect(writes).toHaveLength(1)
    const placed = writes[0].parts
    expect(placed.map((item) => basename(item.path))).toEqual([main, part(2), part(10)])
    expect(placed[0].offset).toBe(0)
    expect(placed[1].offset).toBeGreaterThan(0)
    expect(placed[2].offset).toBeGreaterThan(placed[1].offset)
    expect(placed[2].offset).toBeLessThan(5)
  })

  it('keeps a part it can’t read, marks the failure and doesn’t try again', async () => {
    write(recordings, main)
    write(parts, part(2))
    write(parts, part(3))
    unreadable.add(part(2))
    await backend.recoverLeftoverParts()
    expect(writes).toHaveLength(1)
    // What could be read still went in; the unreadable part stays for the owner.
    expect(leftInParts()).toEqual([part(2), RecordingParts.manifestName(main)])
    expect(readManifest()?.recoveryFailed).toBe(true)
    expect(readManifest()?.parts.map((item) => item.file)).toEqual([main, part(2), part(3)])
    expect(backend.state().partsRecovery).toMatchObject({ fileName: main, succeeded: false })
    // «Показать в проводнике»: that part, selected in `.parts`.
    await backend.call('shell.showItem', ['parts', main])
    expect(shown).toEqual([join(parts, part(2))])
    // The next launch leaves it alone.
    await backend.recoverLeftoverParts()
    expect(writes).toHaveLength(1)
  })

  it('keeps a part that looks like a bare header but has no video track (damaged), not taking it for an empty one', async () => {
    write(recordings, main)
    write(parts, part(2), HEADER)
    unreadable.add(part(2))
    await backend.recoverLeftoverParts()
    expect(leftInParts()).toEqual([part(2), RecordingParts.manifestName(main)])
    expect(backend.state().partsRecovery?.succeeded).toBe(false)
  })

  it('a join that fails keeps every part with video', async () => {
    write(recordings, main)
    write(parts, part(2))
    writeDone = Promise.reject(new Error('disk full'))
    writeDone.catch(() => undefined)
    await backend.recoverLeftoverParts()
    expect(leftInParts()).toEqual([part(2), RecordingParts.manifestName(main)])
    expect(readManifest()?.recoveryFailed).toBe(true)
    expect(backend.state().partsRecovery?.succeeded).toBe(false)
  })

  it('says nothing when no part had video, and leaves alone parts without their recording or of the one recording now', async () => {
    write(recordings, main)
    write(parts, part(2), '')
    write(parts, part(3), HEADER)
    headerOnly.add(part(3))
    write(parts, '2026-11-19_09-00-gone-part2.mp4')
    await backend.recoverLeftoverParts()
    expect(writes).toEqual([])
    expect(leftInParts()).toEqual(['2026-11-19_09-00-gone-part2.mp4'])
    expect(backend.state().partsRecovery).toBeNull()
    const list = (await backend.call('history.list', [])) as { recoveredParts: Record<string, number> }
    expect(list.recoveredParts).toEqual({})
  })

  it('a recording deleted while it waits for its recovery is not put back', async () => {
    write(recordings, main)
    write(parts, part(2))
    const recovery = backend.recoverLeftoverParts(200)
    await backend.call('history.deleteClip', [main])
    await recovery
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(writes).toEqual([])
    expect(existsSync(join(recordings, main))).toBe(false)
    expect(leftInParts()).toEqual([])
    expect(backend.state().partsRecovery).toBeNull()
  })
})
