import XCTest
@testable import WaitingPawsCore

final class RecordingPartsTests: XCTestCase {
    private let main = "2026-11-24_10-37-trenirovka-na-vtornik.mp4"

    func testPartNamesBelongOnlyToTheirOwnRecording() {
        XCTAssertEqual(RecordingParts.partName(main: main, number: 3), "2026-11-24_10-37-trenirovka-na-vtornik-part3.mp4")
        XCTAssertEqual(RecordingParts.partNumber("2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4", main: main), 2)
        XCTAssertEqual(RecordingParts.partNumber("2026-11-24_10-37-trenirovka-na-vtornik-part13.mp4", main: main), 13)
        XCTAssertEqual(RecordingParts.partNumber("2026-11-24_10-37-trenirovka-na-vtornik-part2.MP4", main: main), 2)
        // A second recording of the same minute («-2») has parts of its own.
        let second = "2026-11-24_10-37-trenirovka-na-vtornik-2.mp4"
        XCTAssertNil(RecordingParts.partNumber("2026-11-24_10-37-trenirovka-na-vtornik-2-part2.mp4", main: main))
        XCTAssertEqual(RecordingParts.partNumber("2026-11-24_10-37-trenirovka-na-vtornik-2-part2.mp4", main: second), 2)
        XCTAssertNil(RecordingParts.partNumber("2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4", main: second))
        // Not parts: the main file itself, part 1 (that is the main file), no number, other extensions, the manifest.
        for name in [main, "2026-11-24_10-37-trenirovka-na-vtornik-part1.mp4", "2026-11-24_10-37-trenirovka-na-vtornik-part.mp4",
                     "2026-11-24_10-37-trenirovka-na-vtornik-partx.mp4", "2026-11-24_10-37-trenirovka-na-vtornik-part2.mov",
                     "2026-11-24_10-37-trenirovka-na-vtornik-part-2.mp4", "2026-11-24_10-37-trenirovka-na-vtornik-part٢.mp4",
                     RecordingParts.manifestName(main: main)] {
            XCTAssertNil(RecordingParts.partNumber(name, main: main), name)
        }
        XCTAssertEqual(RecordingParts.manifestName(main: main), "2026-11-24_10-37-trenirovka-na-vtornik.json")
    }

    func testLeftoversGroupPartsInNumberOrderAndSkipWhatMustNotBeTouched() {
        let older = "2026-11-20_09-00-zapis.mp4"
        let recording = "2026-11-25_08-00-zapis.mp4"
        let failed = "2026-11-21_09-00-zapis.mp4"
        let parts = ["2026-11-24_10-37-trenirovka-na-vtornik-part10.mp4", "2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4",
                     "2026-11-24_10-37-trenirovka-na-vtornik-part9.mp4", "2026-11-20_09-00-zapis-part2.mp4",
                     "2026-11-25_08-00-zapis-part2.mp4", "2026-11-21_09-00-zapis-part2.mp4",
                     // Parts of a recording whose main file is gone: left alone.
                     "2026-11-19_09-00-gone-part2.mp4", RecordingParts.manifestName(main: main)]
        let found = RecordingParts.leftovers(recordings: [older, main, recording, failed, "2026-11-23_10-30-whole.mp4", "notes.txt"],
                                             parts: parts, excluding: [recording], failed: [failed])
        XCTAssertEqual(found, [
            RecordingParts.Leftover(main: main, parts: ["2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4",
                                                        "2026-11-24_10-37-trenirovka-na-vtornik-part9.mp4",
                                                        "2026-11-24_10-37-trenirovka-na-vtornik-part10.mp4"]),
            RecordingParts.Leftover(main: older, parts: ["2026-11-20_09-00-zapis-part2.mp4"]),
        ])
        XCTAssertEqual(RecordingParts.leftovers(recordings: [main], parts: []), [])
    }

    func testPlacementTakesTheManifestFirstAndTheFilesDatesOtherwise() {
        let start = Date(timeIntervalSince1970: 1_795_000_000)
        let leftover = RecordingParts.Leftover(main: main, parts: ["2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4",
                                                                   "2026-11-24_10-37-trenirovka-na-vtornik-part3.mp4"])
        let created = [main: start,
                       "2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4": start.addingTimeInterval(810),
                       "2026-11-24_10-37-trenirovka-na-vtornik-part3.mp4": start.addingTimeInterval(812)]
        // No manifest (a recording from before it existed): the files' creation dates.
        XCTAssertEqual(RecordingParts.placement(of: leftover, manifest: nil, created: created), [
            .init(file: main, startedAt: start),
            .init(file: "2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4", startedAt: start.addingTimeInterval(810)),
            .init(file: "2026-11-24_10-37-trenirovka-na-vtornik-part3.mp4", startedAt: start.addingTimeInterval(812)),
        ])
        // The manifest's times win where it lists the file (part 3 began after it was last written).
        let manifest = RecordingParts.Manifest(parts: [
            .init(file: main, startedAt: start.addingTimeInterval(0.4), mediaStartedAt: start.addingTimeInterval(1.6)),
            .init(file: "2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4", startedAt: start.addingTimeInterval(809.5),
                  mediaStartedAt: start.addingTimeInterval(811.2)),
        ])
        XCTAssertEqual(RecordingParts.placement(of: leftover, manifest: manifest, created: created), [
            .init(file: main, startedAt: start.addingTimeInterval(0.4), mediaStartedAt: start.addingTimeInterval(1.6)),
            .init(file: "2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4", startedAt: start.addingTimeInterval(809.5),
                  mediaStartedAt: start.addingTimeInterval(811.2)),
            .init(file: "2026-11-24_10-37-trenirovka-na-vtornik-part3.mp4", startedAt: start.addingTimeInterval(812)),
        ])
        // A file with no time at all: nothing to place it by.
        XCTAssertNil(RecordingParts.placement(of: leftover, manifest: nil, created: [main: start]))
        XCTAssertFalse(RecordingParts.isSequential(RecordingParts.placement(of: leftover, manifest: nil, created: created)!))
    }

    /// Files copied elsewhere (AirDrop, Telegram) get new dates: a part dated hours after the one before it was last
    /// written, or before it began, says nothing about when it was recorded. The parts then go one after another.
    func testDatesThatCannotBeARecordingsPutThePartsOneAfterAnother() throws {
        let start = Date(timeIntervalSince1970: 1_795_000_000)
        let part2 = "2026-11-24_10-37-trenirovka-na-vtornik-part2.mp4", part3 = "2026-11-24_10-37-trenirovka-na-vtornik-part3.mp4"
        let leftover = RecordingParts.Leftover(main: main, parts: [part2, part3])
        let sequential = [RecordingParts.Placed(file: main, startedAt: start), .init(file: part2, startedAt: start),
                          .init(file: part3, startedAt: start)]
        // Copied four hours later: part 2 begins long after the main file was last written.
        let copied = try XCTUnwrap(RecordingParts.placement(
            of: leftover, manifest: nil,
            created: [main: start, part2: start.addingTimeInterval(4 * 3600), part3: start.addingTimeInterval(4 * 3600 + 1)],
            modified: [main: start.addingTimeInterval(810), part2: start.addingTimeInterval(4 * 3600 + 5)]))
        XCTAssertEqual(copied, sequential)
        XCTAssertTrue(RecordingParts.isSequential(copied))
        // A part dated before the one it follows.
        XCTAssertEqual(RecordingParts.placement(
            of: leftover, manifest: nil,
            created: [main: start, part2: start.addingTimeInterval(-60), part3: start.addingTimeInterval(30)],
            modified: [main: start.addingTimeInterval(810)]), sequential)
        // A camera away for nine minutes is still a recording's pause: kept.
        let away = try XCTUnwrap(RecordingParts.placement(
            of: leftover, manifest: nil,
            created: [main: start, part2: start.addingTimeInterval(810 + 540), part3: start.addingTimeInterval(1500)],
            modified: [main: start.addingTimeInterval(810), part2: start.addingTimeInterval(1499)]))
        XCTAssertEqual(away.map(\.startedAt), [start, start.addingTimeInterval(1350), start.addingTimeInterval(1500)])
    }

    func testManifestKeepsFractionsOfASecondAndTheFailedMark() throws {
        let start = Date(timeIntervalSince1970: 1_795_000_000.123)
        let manifest = RecordingParts.Manifest(parts: [.init(file: main, startedAt: start, mediaStartedAt: start.addingTimeInterval(1.25))],
                                               recoveryFailed: true)
        let decoded = try XCTUnwrap(RecordingParts.Manifest.decoded(from: manifest.encoded()))
        XCTAssertEqual(decoded, manifest)
        XCTAssertEqual(decoded.parts[0].mediaStartedAt?.timeIntervalSince1970 ?? 0, 1_795_000_001.373, accuracy: 0.0001)
        XCTAssertNil(RecordingParts.Manifest.decoded(from: Data("not json".utf8)))
        // Written by a build without the mark: still read.
        let plain = try XCTUnwrap(RecordingParts.Manifest.decoded(from: Data(#"{"parts":[]}"#.utf8)))
        XCTAssertNil(plain.recoveryFailed)
    }
}
