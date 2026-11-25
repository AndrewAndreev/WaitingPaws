// Port of RecordingPartsTests.swift: which files are a recording's parts, which recordings a crash left unjoined, and
// where each part goes when they are put back together (the manifest first, the files' dates otherwise, one after
// another when those dates can't be a recording's).
import { describe, expect, it } from 'vitest'
import { RecordingParts, type PlacedFile, type RecordingManifest } from '@core/recordingParts'

const main = '2026-11-24_10-37-trenirovka-na-vtornik.mp4'
const part2 = '2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4'
const part3 = '2026-11-24_10-37-trenirovka-na-vtornik-part3.mp4'
const start = 1_795_000_000_000
const at = (seconds: number) => start + seconds * 1000

describe('RecordingParts', () => {
  it('names parts that belong only to their own recording', () => {
    expect(RecordingParts.partName(main, 3)).toBe('2026-11-24_10-37-trenirovka-na-vtornik-part3.mp4')
    expect(RecordingParts.partNumber(part2, main)).toBe(2)
    expect(RecordingParts.partNumber('2026-11-24_10-37-trenirovka-na-vtornik-part13.mp4', main)).toBe(13)
    expect(RecordingParts.partNumber('2026-11-24_10-37-trenirovka-na-vtornik-part2.MP4', main)).toBe(2)
    // A second recording of the same minute («-2») has parts of its own.
    const second = '2026-11-24_10-37-trenirovka-na-vtornik-2.mp4'
    expect(RecordingParts.partNumber('2026-11-24_10-37-trenirovka-na-vtornik-2-part2.mp4', main)).toBeNull()
    expect(RecordingParts.partNumber('2026-11-24_10-37-trenirovka-na-vtornik-2-part2.mp4', second)).toBe(2)
    expect(RecordingParts.partNumber(part2, second)).toBeNull()
    // Not parts: the main file itself, part 1 (that is the main file), no number, other extensions, the manifest.
    for (const name of [
      main,
      '2026-11-24_10-37-trenirovka-na-vtornik-part1.mp4',
      '2026-11-24_10-37-trenirovka-na-vtornik-part.mp4',
      '2026-11-24_10-37-trenirovka-na-vtornik-partx.mp4',
      '2026-11-24_10-37-trenirovka-na-vtornik-part2.mov',
      '2026-11-24_10-37-trenirovka-na-vtornik-part-2.mp4',
      '2026-11-24_10-37-trenirovka-na-vtornik-part٢.mp4',
      RecordingParts.manifestName(main),
    ]) {
      expect(RecordingParts.partNumber(name, main), name).toBeNull()
    }
    expect(RecordingParts.manifestName(main)).toBe('2026-11-24_10-37-trenirovka-na-vtornik.json')
  })

  it('groups leftovers in part order and skips what must not be touched', () => {
    const older = '2026-11-20_09-00-zapis.mp4'
    const recording = '2026-11-25_08-00-zapis.mp4'
    const failed = '2026-11-21_09-00-zapis.mp4'
    const parts = [
      '2026-11-24_10-37-trenirovka-na-vtornik-part10.mp4',
      part2,
      '2026-11-24_10-37-trenirovka-na-vtornik-part9.mp4',
      '2026-11-20_09-00-zapis-part2.mp4',
      '2026-11-25_08-00-zapis-part2.mp4',
      '2026-11-21_09-00-zapis-part2.mp4',
      // Parts of a recording whose main file is gone: left alone.
      '2026-11-19_09-00-gone-part2.mp4',
      RecordingParts.manifestName(main),
    ]
    const found = RecordingParts.leftovers([older, main, recording, failed, '2026-11-23_10-30-whole.mp4', 'notes.txt'], parts, new Set([recording]), new Set([failed]))
    expect(found).toEqual([
      { main, parts: [part2, '2026-11-24_10-37-trenirovka-na-vtornik-part9.mp4', '2026-11-24_10-37-trenirovka-na-vtornik-part10.mp4'] },
      { main: older, parts: ['2026-11-20_09-00-zapis-part2.mp4'] },
    ])
    expect(RecordingParts.leftovers([main], [])).toEqual([])
  })

  it('places files by the manifest first and by their dates otherwise', () => {
    const leftover = { main, parts: [part2, part3] }
    const created = new Map([
      [main, start],
      [part2, at(810)],
      [part3, at(812)],
    ])
    // No manifest (a recording from before it existed): the files' creation dates.
    const byDates = RecordingParts.placement(leftover, null, created)
    expect(byDates).toEqual([
      { file: main, startedAt: start, mediaStartedAt: null },
      { file: part2, startedAt: at(810), mediaStartedAt: null },
      { file: part3, startedAt: at(812), mediaStartedAt: null },
    ])
    // The manifest's times win where it lists the file (part 3 began after it was last written).
    const manifest: RecordingManifest = {
      parts: [
        { file: main, startedAt: at(0.4), mediaStartedAt: at(1.6) },
        { file: part2, startedAt: at(809.5), mediaStartedAt: at(811.2) },
      ],
      recoveryFailed: null,
    }
    expect(RecordingParts.placement(leftover, manifest, created)).toEqual([
      { file: main, startedAt: at(0.4), mediaStartedAt: at(1.6) },
      { file: part2, startedAt: at(809.5), mediaStartedAt: at(811.2) },
      { file: part3, startedAt: at(812), mediaStartedAt: null },
    ])
    // A file with no time at all: nothing to place it by.
    expect(RecordingParts.placement(leftover, null, new Map([[main, start]]))).toBeNull()
    expect(RecordingParts.isSequential(byDates!)).toBe(false)
  })

  /// Files copied elsewhere (a USB stick, Telegram) get new dates: a part dated hours after the one before it was last
  /// written, or before it began, says nothing about when it was recorded. The parts then go one after another.
  it('puts the parts one after another when their dates cannot be a recording’s', () => {
    const leftover = { main, parts: [part2, part3] }
    const sequential: PlacedFile[] = [
      { file: main, startedAt: start, mediaStartedAt: null },
      { file: part2, startedAt: start, mediaStartedAt: null },
      { file: part3, startedAt: start, mediaStartedAt: null },
    ]
    // Copied four hours later: part 2 begins long after the main file was last written.
    const copied = RecordingParts.placement(
      leftover,
      null,
      new Map([
        [main, start],
        [part2, at(4 * 3600)],
        [part3, at(4 * 3600 + 1)],
      ]),
      new Map([
        [main, at(810)],
        [part2, at(4 * 3600 + 5)],
      ]),
    )
    expect(copied).toEqual(sequential)
    expect(RecordingParts.isSequential(copied!)).toBe(true)
    // A part dated before the one it follows.
    expect(
      RecordingParts.placement(
        leftover,
        null,
        new Map([
          [main, start],
          [part2, at(-60)],
          [part3, at(30)],
        ]),
        new Map([[main, at(810)]]),
      ),
    ).toEqual(sequential)
    // A camera away for nine minutes is still a recording's pause: kept.
    const away = RecordingParts.placement(
      leftover,
      null,
      new Map([
        [main, start],
        [part2, at(810 + 540)],
        [part3, at(1500)],
      ]),
      new Map([
        [main, at(810)],
        [part2, at(1499)],
      ]),
    )
    expect(away?.map((item) => item.startedAt)).toEqual([start, at(1350), at(1500)])
  })

  it('keeps fractions of a second and the failed mark in the manifest, in the Swift app’s JSON', () => {
    const manifest: RecordingManifest = {
      parts: [{ file: main, startedAt: start + 123, mediaStartedAt: start + 1373 }],
      recoveryFailed: true,
    }
    const text = RecordingParts.encodeManifest(manifest)
    const decoded = RecordingParts.decodeManifest(text)!
    expect(decoded.recoveryFailed).toBe(true)
    expect(decoded.parts[0].file).toBe(main)
    expect(decoded.parts[0].startedAt).toBeCloseTo(start + 123, 3)
    expect(decoded.parts[0].mediaStartedAt!).toBeCloseTo(start + 1373, 3)
    // Swift's default `Date` coding: seconds since 2001-01-01 as a double; nil keys left out.
    const json = JSON.parse(text)
    expect(json.parts[0].startedAt).toBeCloseTo(1_795_000_000.123 - 978_307_200, 6)
    expect(JSON.parse(RecordingParts.encodeManifest({ parts: [{ file: main, startedAt: start, mediaStartedAt: null }], recoveryFailed: null }))).toEqual({
      parts: [{ file: main, startedAt: 816_692_800 }],
    })
    expect(RecordingParts.decodeManifest('not json')).toBeNull()
    expect(RecordingParts.decodeManifest('{"parts":[{"file":1,"startedAt":0}]}')).toBeNull()
    // Written by a build without the mark: still read.
    expect(RecordingParts.decodeManifest('{"parts":[]}')).toEqual({ parts: [], recoveryFailed: null })
  })

  it('reads a manifest the Mac app wrote', () => {
    // `JSONEncoder` with `.prettyPrinted, .sortedKeys`, as `RecordingParts.Manifest.encoded()` writes it.
    const swift = `{
  "parts" : [
    {
      "file" : "${main}",
      "mediaStartedAt" : 816692801.25,
      "startedAt" : 816692800.5
    },
    {
      "file" : "${part2}",
      "startedAt" : 816693610
    }
  ]
}`
    expect(RecordingParts.decodeManifest(swift)).toEqual({
      parts: [
        { file: main, startedAt: start + 500, mediaStartedAt: start + 1250 },
        { file: part2, startedAt: at(810), mediaStartedAt: null },
      ],
      recoveryFailed: null,
    })
  })
})
