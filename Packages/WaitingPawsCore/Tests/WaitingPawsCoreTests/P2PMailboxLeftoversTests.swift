import XCTest
@testable import WaitingPawsCore

/// What a device left in the mailbox goes when its time comes, and never later than first asked.
final class P2PMailboxLeftoversTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_000_000)

    func testARecordGoesWhenItsTimeComes() {
        var left = P2PMailboxLeftovers()
        XCTAssertTrue(left.isEmpty)
        XCTAssertNil(left.next)
        left.add("answer", at: start.addingTimeInterval(60))
        left.add("knock", at: start.addingTimeInterval(90))
        XCTAssertEqual(left.names(dueBy: start), [])
        XCTAssertEqual(left.next, start.addingTimeInterval(60))
        XCTAssertEqual(left.names(dueBy: start.addingTimeInterval(60)), ["answer"])
        XCTAssertEqual(left.names(dueBy: start.addingTimeInterval(120)), ["answer", "knock"])
    }

    func testAnExchangeThatIsOverBringsAKnockForwardButNothingPutsItOff() {
        var left = P2PMailboxLeftovers()
        // Posted: it goes after 90 s even if the app quits during the wait.
        left.add("knock", at: start.addingTimeInterval(90))
        // Answered after 4 s: it goes now.
        left.add("knock", at: start.addingTimeInterval(4))
        XCTAssertEqual(left.names(dueBy: start.addingTimeInterval(4)), ["knock"])
        // A later time for the same record keeps the earlier one.
        left.add("knock", at: start.addingTimeInterval(500))
        XCTAssertEqual(left.next, start.addingTimeInterval(4))
    }

    func testGoneRecordsLeaveTheListAndItSurvivesARelaunch() throws {
        var left = P2PMailboxLeftovers()
        left.add("a", at: start)
        left.add("b", at: start.addingTimeInterval(1))
        let reloaded = try JSONDecoder().decode(P2PMailboxLeftovers.self, from: JSONEncoder().encode(left))
        XCTAssertEqual(reloaded, left)
        left.remove(["a", "never-there"])
        XCTAssertEqual(left.names(dueBy: start.addingTimeInterval(10)), ["b"])
        left.remove(["b"])
        XCTAssertTrue(left.isEmpty)
    }
}
