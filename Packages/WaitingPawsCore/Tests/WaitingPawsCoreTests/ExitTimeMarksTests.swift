import XCTest
@testable import WaitingPawsCore

/// «4 выход - 50мин - 1ч 10мин - 1ч 30мин»: an exit of several times is the last one with the earlier ones as marks.
final class ExitTimeMarksTests: XCTestCase {
    override func setUp() {
        super.setUp()
        CoreLanguage.current = .ru
    }

    private func exit(_ line: String, file: StaticString = #filePath, line number: UInt = #line) -> PlannedExit {
        guard let exit = PlanParser.parseExit(line) else {
            XCTFail("no exit in «\(line)»", file: file, line: number)
            return PlannedExit(number: 0, duration: 0)
        }
        return exit
    }

    func testThreeTimesAreTheLastWithTwoMarks() {
        let parsed = exit("4 выход - 50мин - 1ч 10мин - 1ч 30мин + рюкзак + куртка + ключ")
        XCTAssertEqual(parsed.duration, 90 * 60)
        XCTAssertEqual(parsed.marks, [50 * 60, 70 * 60])
        XCTAssertEqual(parsed.triggers, ["рюкзак", "куртка", "ключ"])
        XCTAssertEqual(parsed.durationDescription, "50 мин – 1 ч 30 мин")
        XCTAssertEqual(parsed.compactTimeText, "50м–90м")
        XCTAssertEqual(parsed.shortest, 50 * 60)
    }

    func testTwoTimesInWords() {
        let parsed = exit("5 выход - 1 час 15 минут - 1 час 30 минут + обувь + куртка + ключ")
        XCTAssertEqual(parsed.duration, 90 * 60)
        XCTAssertEqual(parsed.marks, [75 * 60])
    }

    func testOtherWaysToWriteARange() {
        XCTAssertEqual(exit("3 выход - 45-60 секунд").marks, [45])
        XCTAssertEqual(exit("3 выход - 45-60 секунд").duration, 60)
        XCTAssertEqual(exit("3 выход - 45–60 секунд").duration, 60)
        XCTAssertEqual(exit("3 выход - 1-1,5 минуты").marks, [60])
        XCTAssertEqual(exit("3 выход - 1-1,5 минуты").duration, 90)
        XCTAssertEqual(exit("3 выход - от 45 до 60 секунд").marks, [45])
        XCTAssertEqual(exit("3 выход - от 50 минут до 1 часа 30 минут").marks, [50 * 60])
        XCTAssertEqual(exit("3 выход — 50 мин — 1 ч").duration, 3600)
        XCTAssertEqual(exit("Exit 2 - 45-60 seconds").marks, [45])
        XCTAssertEqual(exit("Exit 2 - from 50 min to 1 h 30 min").duration, 90 * 60)
    }

    func testSeveralBareNumbersTakeTheUnitAtTheEnd() {
        // The trainer's 2026-12-09 plan: extended in steps as the dog allows.
        let parsed = exit("4 выход - 25-30-45-60 минут + обувь + сумка/рюкзак + куртка + ключ")
        XCTAssertEqual(parsed.duration, 60 * 60)
        XCTAssertEqual(parsed.marks, [25 * 60, 30 * 60, 45 * 60])
        XCTAssertEqual(parsed.triggers, ["обувь", "сумка/рюкзак", "куртка", "ключ"])
        XCTAssertEqual(exit("4 выход - 30-45 мин - 1 ч").marks, [30 * 60, 45 * 60])
        XCTAssertEqual(exit("4 выход - 30-45 мин - 1 ч").duration, 3600)
        // No unit anywhere: no range.
        XCTAssertEqual(exit("4 выход - 25-30-45").marks, [])
    }

    func testOneTimeStaysOneTime() {
        let sum = exit("3 выход - 1 мин 30 сек")
        XCTAssertEqual(sum.duration, 90)
        XCTAssertEqual(sum.marks, [])
        // The second time no later: not a range, the times add up as before.
        XCTAssertEqual(exit("3 выход - 1 мин - 30 сек").duration, 90)
        XCTAssertEqual(exit("3 выход - 1 мин - 30 сек").marks, [])
        // A part that is no time.
        XCTAssertEqual(exit("3 выход - 10 секунд - выйти и вернуться").duration, 10)
        XCTAssertEqual(exit("3 выход - 10 секунд - выйти и вернуться").marks, [])
        XCTAssertEqual(exit("1 выход - 0 секунд (выйти и сразу вернуться)").marks, [])
    }

    func testRangeWithUntilStanding() {
        let parsed = exit("6 выход - 45 секунд - 1 минута ИЛИ до вставания + куртка")
        XCTAssertEqual(parsed.duration, 60)
        XCTAssertEqual(parsed.marks, [45])
        XCTAssertTrue(parsed.untilStanding)
        XCTAssertEqual(parsed.triggers, ["куртка"])
    }

    func testWholeScheduleEstimate() {
        let plan = PlanParser.parse("""
        ➡️ Все перерывы 2 минуты
        1 выход - 5 секунд
        2 выход - 15 секунд + рюкзак + куртка + ключ
        3 выход - 1 минута + рюкзак + куртка + ключ
        4 выход - 50мин - 1ч 10мин - 1ч 30мин + рюкзак + куртка + ключ
        💫 Через 3 минуты можно вызвать лифт
        """)
        XCTAssertEqual(plan.exits.map(\.duration), [5, 15, 60, 5400])
        XCTAssertEqual(plan.exits[3].marks, [3000, 4200])
        XCTAssertEqual(plan.estimatedDuration, 5 + 15 + 60 + 5400 + 3 * 120)
        XCTAssertEqual(plan.estimatedShortestDuration, 5 + 15 + 60 + 3000 + 3 * 120)
    }

    func testAChangedTimeDropsTheMarksPastIt() {
        var exit = PlannedExit(number: 1, duration: 5400, marks: [3000, 4200])
        exit.duration = 4000
        XCTAssertEqual(exit.marks, [3000])
        exit.duration = 6000
        XCTAssertEqual(exit.marks, [3000])
        exit.duration = 2000
        XCTAssertEqual(exit.marks, [])
        XCTAssertFalse(exit.hasMarks)
        XCTAssertEqual(PlannedExit(number: 1, duration: 60, marks: [90, 30, 30, -5]).marks, [30])
    }

    func testMarksTravelOnlyWhereThereAreSome() throws {
        let plain = PlannedExit(number: 1, duration: 60)
        let plainJSON = String(decoding: try JSONEncoder().encode(plain), as: UTF8.self)
        XCTAssertFalse(plainJSON.contains("marks"))

        let range = PlannedExit(number: 4, duration: 5400, marks: [3000, 4200])
        let decoded = try JSONDecoder().decode(PlannedExit.self, from: try JSONEncoder().encode(range))
        XCTAssertEqual(decoded, range)

        // A plan of a build before marks.
        let old = #"{"id":"6F9619FF-8B86-D011-B42D-00C04FC964FF","number":1,"duration":10,"untilStanding":false}"#
        XCTAssertEqual(try JSONDecoder().decode(PlannedExit.self, from: Data(old.utf8)).marks, [])
    }

    func testTheResultKeepsTheRange() throws {
        var plan = TrainingPlan(exits: [PlannedExit(number: 1, duration: 5400, marks: [3000, 4200])])
        plan.defaultBreak = 60
        let start = Date(timeIntervalSince1970: 1_000_000)
        let session = TrainingSession(plan: plan, clock: { start })
        session.startExit(at: start)
        session.markBehindDoor(at: start.addingTimeInterval(5))
        // Past the first time the plan still runs: to the last one.
        XCTAssertGreaterThan(session.remaining(at: start.addingTimeInterval(5 + 3600)) ?? 0, 1700)
        session.endExit(at: start.addingTimeInterval(5 + 3900))
        let result = try XCTUnwrap(session.results.first)
        XCTAssertEqual(result.plannedDuration, 5400)
        XCTAssertEqual(result.plannedMarks, [3000, 4200])
        XCTAssertEqual(result.plannedShortest, 3000)
        XCTAssertEqual(result.plannedText, "50 мин – 1 ч 30 мин")
        XCTAssertEqual(result.plannedClock, "50:00–1:30:00")

        let decoded = try JSONDecoder().decode(ExitResult.self, from: try JSONEncoder().encode(result))
        XCTAssertEqual(decoded, result)
        var one = result
        one.plannedMarks = []
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(one), as: UTF8.self).contains("plannedMarks"))
    }
}
