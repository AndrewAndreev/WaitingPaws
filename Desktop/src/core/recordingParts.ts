// Port of the Swift `RecordingParts` (Packages/WaitingPawsCore/Sources/WaitingPawsCore/Go2RTC/RecordingParts.swift):
// the parts of a recording on disk. A recording starts in its main file in `Recordings`; every stream drop-out starts
// the next part, `Recordings/.parts/<main>-part<N>.mp4`, and the parts are joined into the main file when the recording
// stops. An app that crashed (or was ended before the join was done) leaves them there: `leftovers` finds them at the
// next launch, `placement` says where each one goes in the joined video. Dates are epoch milliseconds, as everywhere in
// the core; the manifest on disk keeps Swift's own date coding.
import { expectArray, expectBool, expectNumber, expectObject, expectString } from './codable'

/// A recording whose parts were never joined into its main file.
export interface RecordingLeftover {
  /// The main file's name (in `Recordings`).
  main: string
  /// Its parts' names (in `.parts`), in order.
  parts: string[]
}

/// Where one file of a recording begins.
export interface PlacedFile {
  file: string
  /// When the part was asked for (epoch ms).
  startedAt: number
  /// When its first frame arrived (the camera's next keyframe), if known.
  mediaStartedAt: number | null
}

/// «<main>.json» in `.parts`: the recording's files as they began, so a recovery puts each part at its own time. The
/// same JSON as the Swift `RecordingParts.Manifest`: dates as seconds since 2001-01-01 (a double, `JSONEncoder`'s
/// default), nil keys left out.
export interface RecordingManifest {
  /// The main file first, then the parts in order.
  parts: PlacedFile[]
  /// Recovering these parts failed (a part with video could not be read): not tried again at the next launch.
  recoveryFailed: boolean | null
}

/// Swift's reference date, 2001-01-01 00:00:00 UTC, in epoch ms.
const REFERENCE_DATE = 978_307_200_000

function stem(name: string): string {
  return name.toLowerCase().endsWith('.mp4') ? name.slice(0, -4) : name
}

/// Swift's `String` order (`sorted(by: >)` on file names): code points, which UTF-16 units match for these names.
function descending(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0
}

export const RecordingParts = {
  directoryName: '.parts',

  /// The longest a camera may plausibly have been away between two parts (seconds): a later part dated past it was
  /// copied (or its dates otherwise lost), not recorded then.
  longestGap: 10 * 60,

  /// «<main>-part<N>.mp4» for the main file «<main>.mp4».
  partName(main: string, number: number): string {
    return `${stem(main)}-part${number}.mp4`
  },

  /// N of «<main>-part<N>.mp4», null for any other file. A second recording of the same minute is «<main>-2.mp4»: its
  /// parts are «<main>-2-part<N>.mp4», which never match «<main>».
  partNumber(name: string, main: string): number | null {
    if (!name.toLowerCase().endsWith('.mp4')) return null
    const prefix = stem(main) + '-part'
    const partStem = name.slice(0, -4)
    if (!partStem.startsWith(prefix)) return null
    const digits = partStem.slice(prefix.length)
    if (!/^[0-9]+$/.test(digits)) return null
    const number = Number(digits)
    return Number.isSafeInteger(number) && number >= 2 ? number : null
  },

  /// The list of a recording's parts next to them, «<main>.json» in `.parts`: written as parts begin, read when the app
  /// recovers them after a crash, removed with them.
  manifestName(main: string): string {
    return `${stem(main)}.json`
  },

  /// The recordings among `recordings` (file names in `Recordings`) that have parts among `parts` (names in `.parts`),
  /// newest name first, leaving out `excluding` (the one being recorded) and those whose recovery already failed once
  /// (`failed`: it would only fail again at every launch). Parts without their main file are left alone.
  leftovers(recordings: string[], parts: string[], excluding: ReadonlySet<string> = new Set(), failed: ReadonlySet<string> = new Set()): RecordingLeftover[] {
    return recordings
      .filter((name) => name.toLowerCase().endsWith('.mp4') && !excluding.has(name) && !failed.has(name))
      .sort(descending)
      .flatMap((main) => {
        const mine = parts
          .flatMap((name) => {
            const number = RecordingParts.partNumber(name, main)
            return number === null ? [] : [{ name, number }]
          })
          .sort((a, b) => a.number - b.number)
          .map((part) => part.name)
        return mine.length ? [{ main, parts: mine }] : []
      })
  },

  /// The main file and then the parts of `leftover`, each with its times: from the manifest when it lists the file
  /// (exact), else from the file's creation date (when the part was asked for: the video starts up to a keyframe
  /// interval later, so the joins may be a second or two off). Dates that cannot be a recording's (a part begun before
  /// the one it follows, or long after that one was last written: files copied elsewhere get new dates) give every file
  /// the main one's time instead: the join then puts the parts one after another, in their order, without the pauses
  /// between them. Null when a file has no time at all.
  placement(
    leftover: RecordingLeftover,
    manifest: RecordingManifest | null,
    created: ReadonlyMap<string, number>,
    modified: ReadonlyMap<string, number> = new Map(),
  ): PlacedFile[] | null {
    const placed: PlacedFile[] = []
    let datesHold = true
    for (const file of [leftover.main, ...leftover.parts]) {
      const listed = manifest?.parts.find((part) => part.file === file)
      const date = created.get(file)
      if (listed) {
        placed.push({ file, startedAt: listed.startedAt, mediaStartedAt: listed.mediaStartedAt })
      } else if (date !== undefined) {
        const previous = placed[placed.length - 1]
        if (previous) {
          if (date < previous.startedAt) datesHold = false
          const end = modified.get(previous.file)
          if (end !== undefined && date > end + RecordingParts.longestGap * 1000) datesHold = false
        }
        placed.push({ file, startedAt: date, mediaStartedAt: null })
      } else {
        return null
      }
    }
    if (datesHold || !placed.length) return placed
    const start = placed[0].startedAt
    return placed.map((item) => ({ file: item.file, startedAt: start, mediaStartedAt: null }))
  },

  /// Whether `placed` came out of `placement` one after another (its dates did not hold).
  isSequential(placed: PlacedFile[]): boolean {
    return placed.length > 1 && placed.every((item) => item.startedAt === placed[0].startedAt && item.mediaStartedAt === null)
  },

  /// The manifest as the Swift app writes it (sorted keys, pretty printed).
  encodeManifest(manifest: RecordingManifest): string {
    const seconds = (date: number) => (date - REFERENCE_DATE) / 1000
    const json: Record<string, unknown> = {
      parts: manifest.parts.map((part) => ({
        file: part.file,
        ...(part.mediaStartedAt !== null ? { mediaStartedAt: seconds(part.mediaStartedAt) } : {}),
        startedAt: seconds(part.startedAt),
      })),
    }
    if (manifest.recoveryFailed !== null) json.recoveryFailed = manifest.recoveryFailed
    return JSON.stringify(json, null, 2)
  },

  /// A manifest written here or by the Mac/iPhone app; null for anything `JSONDecoder` would refuse.
  decodeManifest(text: string): RecordingManifest | null {
    try {
      const root = expectObject(JSON.parse(text))
      const date = (value: unknown, path: string) => REFERENCE_DATE + expectNumber(value, path) * 1000
      const parts = expectArray(root.parts, 'parts', (value, path) => {
        const part = expectObject(value, path)
        return {
          file: expectString(part.file, `${path}.file`),
          startedAt: date(part.startedAt, `${path}.startedAt`),
          mediaStartedAt: part.mediaStartedAt === undefined || part.mediaStartedAt === null ? null : date(part.mediaStartedAt, `${path}.mediaStartedAt`),
        }
      })
      const failed = root.recoveryFailed
      return { parts, recoveryFailed: failed === undefined || failed === null ? null : expectBool(failed, 'recoveryFailed') }
    } catch {
      return null
    }
  },
}
