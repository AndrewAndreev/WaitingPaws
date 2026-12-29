import XCTest
@testable import WaitingPawsCore

final class SyncRolesTests: XCTestCase {
    private let anna = SyncRoles.Linked(id: "anna", knowsRoles: true)
    private let mark = SyncRoles.Linked(id: "mark", knowsRoles: true)
    private let old = SyncRoles.Linked(id: "old", knowsRoles: false)
    private let start = Date(timeIntervalSince1970: 1_800_000_000)

    func testTheFirstIPhoneRunsAndTheSecondWatches() {
        var roles = SyncRoles()
        roles.update(linked: [anna], trainingRuns: false, now: start)
        XCTAssertNil(roles.controllerID, "alone it may do everything")
        roles.update(linked: [anna, mark], trainingRuns: false, now: start)
        XCTAssertEqual(roles.controllerID, "anna")
        XCTAssertFalse(roles.isMainAway)
    }

    /// The main iPhone's link drops in a training: the other one still only watches, however long it takes, and the
    /// first runs the training again when it is back (2026-12-25: it came back view-only).
    func testTheMainIPhoneKeepsTheRoleThroughADrop() {
        var roles = SyncRoles()
        roles.update(linked: [anna, mark], trainingRuns: true, now: start)
        roles.update(linked: [mark], trainingRuns: true, now: start + 5)
        XCTAssertEqual(roles.controllerID, "anna")
        XCTAssertTrue(roles.isMainAway)
        roles.update(linked: [mark], trainingRuns: true, now: start + 7200)
        XCTAssertEqual(roles.controllerID, "anna")
        // Back, now the latest linked.
        roles.update(linked: [mark, anna], trainingRuns: true, now: start + 7201)
        XCTAssertEqual(roles.controllerID, "anna")
        XCTAssertFalse(roles.isMainAway)
    }

    /// Both links drop (the Mac's Wi-Fi), and the second iPhone is back first.
    func testTheSecondIPhoneBackFirstStillWatches() {
        var roles = SyncRoles()
        roles.update(linked: [anna, mark], trainingRuns: true, now: start)
        roles.update(linked: [], trainingRuns: true, now: start + 1)
        roles.update(linked: [mark], trainingRuns: true, now: start + 3)
        XCTAssertEqual(roles.controllerID, "anna")
        roles.update(linked: [mark, anna], trainingRuns: true, now: start + 9)
        XCTAssertEqual(roles.controllerID, "anna")
    }

    func testAChoiceOnTheHostWinsWhileTheMainIPhoneIsAway() {
        var roles = SyncRoles()
        roles.update(linked: [anna, mark], trainingRuns: true, now: start)
        roles.update(linked: [mark], trainingRuns: true, now: start + 5)
        roles.choose("mark")
        roles.update(linked: [mark], trainingRuns: true, now: start + 6)
        XCTAssertNil(roles.controllerID, "alone and the main one: it may do everything")
        roles.update(linked: [mark, anna], trainingRuns: true, now: start + 20)
        XCTAssertEqual(roles.controllerID, "mark")
    }

    func testLeavingByItselfFreesTheRole() {
        var roles = SyncRoles()
        roles.update(linked: [anna, mark], trainingRuns: true, now: start)
        roles.leave("mark")
        roles.update(linked: [anna, mark], trainingRuns: true, now: start)
        XCTAssertEqual(roles.controllerID, "anna", "a watcher leaving changes nothing")
        roles.leave("anna")
        roles.update(linked: [mark], trainingRuns: true, now: start + 1)
        XCTAssertNil(roles.controllerID)
        XCTAssertEqual(roles.mainID, "mark")
    }

    /// With no training the role isn't kept for good: yesterday's main iPhone must not lock today's only one.
    func testWithoutATrainingTheRoleIsKeptForAWhileOnly() {
        var roles = SyncRoles()
        roles.update(linked: [anna, mark], trainingRuns: false, now: start)
        roles.update(linked: [mark], trainingRuns: false, now: start + 1)
        roles.update(linked: [mark], trainingRuns: false, now: start + SyncRoles.idleHold - 1)
        XCTAssertEqual(roles.controllerID, "anna")
        roles.update(linked: [mark], trainingRuns: false, now: start + 1 + SyncRoles.idleHold)
        XCTAssertNil(roles.controllerID)
        XCTAssertEqual(roles.mainID, "mark")
    }

    /// An older iPhone can't be told to only watch, so nobody is; and its drop leaves nothing to keep.
    func testAnOlderIPhoneKeepsEveryoneInCharge() {
        var roles = SyncRoles()
        roles.update(linked: [old, mark], trainingRuns: true, now: start)
        XCTAssertNil(roles.controllerID)
        roles.update(linked: [mark], trainingRuns: true, now: start + 1)
        XCTAssertNil(roles.controllerID)
        XCTAssertEqual(roles.mainID, "mark")
        roles.update(linked: [mark, old], trainingRuns: true, now: start + 2)
        XCTAssertNil(roles.controllerID)
    }
}
