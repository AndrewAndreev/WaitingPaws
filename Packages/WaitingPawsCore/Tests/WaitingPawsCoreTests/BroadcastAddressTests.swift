import XCTest
@testable import WaitingPawsCore

/// «Эфир в Telegram»: what a paste of Telegram's server address and stream key gives, and how the key shows.
final class BroadcastAddressTests: XCTestCase {
    private let key = "1234567890:AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_St"

    func testKeyAlone() {
        XCTAssertEqual(BroadcastAddress.parse(key), .init(key: key))
        XCTAssertEqual(BroadcastAddress.parse("  \(key)\n"), .init(key: key))
        XCTAssertTrue(BroadcastAddress.isTelegramKey(key))
    }

    func testServerAlone() {
        XCTAssertEqual(BroadcastAddress.parse("rtmps://dc4-1.rtmp.t.me/s/"), .init(server: "rtmps://dc4-1.rtmp.t.me/s/"))
        // Without the last slash, as some copy it.
        XCTAssertEqual(BroadcastAddress.parse("rtmps://dc4-1.rtmp.t.me/s"), .init(server: "rtmps://dc4-1.rtmp.t.me/s/"))
        XCTAssertTrue(BroadcastAddress.isTelegramServer("rtmps://dc4-1.rtmp.t.me/s/"))
        XCTAssertFalse(BroadcastAddress.isTelegramServer("rtmp://a.rtmp.youtube.com/live2/"))
        XCTAssertEqual(BroadcastAddress.host(of: "rtmps://dc4-1.rtmp.t.me/s/"), "dc4-1.rtmp.t.me")
    }

    /// The whole stream URL, as OBS shows it, and Telegram's two lines copied together with their titles.
    func testServerAndKeyTogether() {
        let both = BroadcastAddress.Paste(server: "rtmps://dc4-1.rtmp.t.me/s/", key: key)
        XCTAssertEqual(BroadcastAddress.parse("rtmps://dc4-1.rtmp.t.me/s/\(key)"), both)
        XCTAssertEqual(BroadcastAddress.parse("rtmps://dc4-1.rtmp.t.me/s/\n\(key)"), both)
        XCTAssertEqual(BroadcastAddress.parse("URL сервера\nrtmps://dc4-1.rtmp.t.me/s/\nКлюч трансляции\n\(key)"), both)
        XCTAssertEqual(BroadcastAddress.parse("Server URL: rtmps://dc4-1.rtmp.t.me/s/ Stream key: \(key)"), both)
        XCTAssertEqual(BroadcastAddress.url(server: "rtmps://dc4-1.rtmp.t.me/s/", key: key), "rtmps://dc4-1.rtmp.t.me/s/\(key)")
        XCTAssertEqual(BroadcastAddress.url(server: "rtmps://dc4-1.rtmp.t.me/s", key: "k"), "rtmps://dc4-1.rtmp.t.me/s/k")
    }

    func testWhatIsNotAKey() {
        XCTAssertEqual(BroadcastAddress.parse("   ").problem, .empty)
        XCTAssertEqual(BroadcastAddress.parse("https://t.me/+AbCdEf123").problem, .notAKey)
        XCTAssertEqual(BroadcastAddress.parse("t.me/mychannel").problem, .notAKey)
        XCTAssertEqual(BroadcastAddress.parse("Привет, это ключ").problem, .notAKey)
        XCTAssertEqual(BroadcastAddress.parse("rtmps:///s/").problem, .badServer)
        // A key broken in two by a line break.
        XCTAssertEqual(BroadcastAddress.parse("1234567890:AbCdEfGh\nIjKlMnOp0123").problem, .spaces)
        XCTAssertFalse(BroadcastAddress.isTelegramKey("AbCdEfGhIjKl"))
        XCTAssertFalse(BroadcastAddress.isTelegramKey("60:short"))
    }

    /// Enough to compare with the key in Telegram, not enough to stream with.
    func testFingerprint() {
        XCTAssertEqual(BroadcastAddress.fingerprint(key), "12••••St")
        XCTAssertEqual(BroadcastAddress.fingerprint("short"), "••••")
    }

    /// The stream's state reaches the iPhone; a phase from a later Mac doesn't break the whole state, and an iPhone
    /// from before the stream reads the state without it.
    func testStateAndCommandsTravel() throws {
        let broadcast = SyncBroadcast(phase: .live, since: Date(timeIntervalSince1970: 1_790_000_000), cameraTitle: "C302",
                                      quality: "480p", sound: true, keyHint: "12••••St",
                                      keySavedAt: Date(timeIntervalSince1970: 1_789_999_000))
        let state = SyncState(session: nil, recordingSince: nil, cameraReady: true, cameraTitle: "C302", streamName: "hall",
                              lastRecord: nil, broadcast: broadcast)
        guard case .state(let decoded) = try SyncMessage.decode(SyncMessage.state(state).encoded()) else {
            return XCTFail("no state")
        }
        XCTAssertEqual(decoded.broadcast, broadcast)
        XCTAssertTrue(broadcast.isOn)

        var json = try JSONSerialization.jsonObject(with: SyncMessage.state(state).encoded()) as! [String: Any]
        var payload = (json["state"] as! [String: Any])["_0"] as! [String: Any]
        var later = payload["broadcast"] as! [String: Any]
        later["phase"] = "paused"
        payload["broadcast"] = later
        json["state"] = ["_0": payload]
        guard case .state(let fromLater) = try SyncMessage.decode(JSONSerialization.data(withJSONObject: json)) else {
            return XCTFail("no state")
        }
        XCTAssertEqual(fromLater.broadcast?.phase, .connecting)

        for command in [SyncCommand.startBroadcast(), .startBroadcast(server: "rtmps://dc4-1.rtmp.t.me/s/", key: key),
                        .stopBroadcast] {
            XCTAssertEqual(try SyncMessage.decode(SyncMessage.command(command).encoded()), .command(command))
        }
        // The host's log names the command; the key shows only by its fingerprint.
        let logged = SyncCommand.startBroadcast(server: "rtmps://dc4-1.rtmp.t.me/s/", key: key).logText
        XCTAssertFalse(logged.contains(key))
        XCTAssertTrue(logged.contains("12••••St") && logged.contains("dc4-1.rtmp.t.me"))
        XCTAssertEqual(SyncCommand.startBroadcast().logText, "startBroadcast(server: saved, key: saved)")
        XCTAssertEqual(SyncCommand.stopBroadcast.logText, "stopBroadcast")
    }
}
