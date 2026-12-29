import CloudKit
import Foundation
import Network
import Observation
import WaitingPawsCore
#if canImport(Go2RTC)
import Go2RTC
#endif

/// This device's direct links (an experiment, see `SyncP2P` in the core): on the iPhone its two links to the Mac it is
/// linked with (`lan` over Wi-Fi, `out` bound to cellular — the path it has away from home, checked while still home),
/// on the Mac the answering side of each iPhone's. The Go side (`GoMobile/p2p`) does the WebRTC; this keeps the links,
/// routes their signals over the sync link and keeps their status for the UI. Never in the sync link's way: a link that
/// fails only says so.
///
/// The iPhone's `out` link also forwards two local ports to the Mac's services (`directRoute`): when the home network is
/// gone, `SyncClient` joins the Mac through it and the camera's picture comes the same way.
///
/// With no link up at all — the app relaunched away from home, or its link died there — the iPhone knocks at the Mac's
/// door (`P2PDoorKnock`, `GoMobile/p2p` door.go): its new link's offer goes sealed to the Mac's fixed UDP port and the
/// answer comes back the same way. The Mac keeps the home router open for the iPhone's carrier ports meanwhile.
@MainActor
@Observable
final class P2PLinks {
    struct Key: Hashable {
        let peer: String
        let kind: P2PLinkKind
    }

    /// The links' last status, by peer (device id) and kind.
    private(set) var statuses: [Key: P2PLinkStatus] = [:]
    /// Why a link could not start at all ("no cellular data"), by key.
    private(set) var unavailable: [Key: String] = [:]
    /// A link that died with no way to set it up again: away from home there is no sync link to carry a new offer,
    /// and nothing else can (no server).
    private(set) var needsServer: Set<Key> = []
    /// Mac: what the router said (nil before it was asked).
    private(set) var router: P2PRouterResult?
    private(set) var isProbingRouter = false
    /// iPhone: the last time the app came back from the background, how long it was away and which links still answered
    /// after it (the background test).
    private(set) var lastResume: Resume?
    /// iPhone: the host the links were last started to (its id), also after the sync link dropped.
    private(set) var lastPeer: String?
    /// The kind's first result on this link (connected or failed), once per link: the iPhone says it in a bubble.
    @ObservationIgnored var onFirstResult: ((Key, P2PLinkStatus) -> Void)?
    /// Sends a signal to the peer over the sync link; false when there is no link to that peer now.
    @ObservationIgnored var sendSignal: ((_ peer: String, SyncP2PSignal) -> Bool)?
    /// iPhone: whether the Mac can be reached through the `out` link, or the home network looks gone, changed
    /// (also Wi-Fi going or coming): `SyncClient` picks its way again.
    @ObservationIgnored var onRouteChange: (() -> Void)?
    /// Mac: the services an iPhone may reach over its links' streams ("sync", "go2rtc") → "address:port".
    @ObservationIgnored var servicesProvider: (() -> [String: String])?

    /// The door: the Mac's on `doorPort` while it lets iPhones in, the iPhone's (on cellular) while it knocks.
    private(set) var doorStatus: P2PDoorStatus?
    /// iPhone: the Mac it knocked at last, until a link to it is up.
    private(set) var knocking: String?
    /// The pairing secret kept for a peer (Mac: an iPhone's, iPhone: its Mac's): knocks are sealed with it.
    @ObservationIgnored var pairingSecret: ((_ peer: String) -> String?)?
    /// Mac: the paired iPhones (whose keys may open a knock); one is joined over sync now; the door is wanted
    /// (iPhones are let in).
    @ObservationIgnored var pairedPeers: (() -> [String])?
    @ObservationIgnored var isPeerLinked: ((String) -> Bool)?
    @ObservationIgnored var doorWanted: (() -> Bool)?
    /// iPhone: the Mac it rejoins on its own, whether Bonjour sees that Mac, whether sync is up over the home network.
    @ObservationIgnored var knockTarget: (() -> String?)?
    @ObservationIgnored var seesOnLAN: ((String) -> Bool)?
    @ObservationIgnored var isLinkedOverLAN: (() -> Bool)?

    /// iPhone: the local ports (on 127.0.0.1) that the `out` link forwards to the Mac's sync listener and go2rtc.
    struct DirectRoute: Equatable {
        let sync: Int
        let go2rtc: Int
    }

    struct Resume: Equatable {
        let at: Date
        let away: TimeInterval
        /// nil while it is still being found out (a few seconds after the return).
        var survived: [P2PLinkKind: Bool]?
    }

    static let stunServers = ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"]

    @ObservationIgnored private var links: [Key: Handle] = [:]
    @ObservationIgnored private var reported: Set<Key> = []
    @ObservationIgnored private var lastLogged: [Key: String] = [:]
    @ObservationIgnored private var backgroundSince: Date?
    /// When the app last came back from the background (or launched): a link's silence counts from here.
    @ObservationIgnored private var awakeSince = Date()
    @ObservationIgnored let network = P2PNetwork()
    @ObservationIgnored private var lastRoute: String?

    @ObservationIgnored private var door: DoorHandle?
    @ObservationIgnored private var doorGuard = P2PDoorGuard()
    /// The knock's other way: the app's public CloudKit database (needs no address, port or open router).
    @ObservationIgnored let mailbox = P2PMailbox()
    /// Mac: the pair and knock an iPhone's knock through the mailbox came with: that link's answer goes back there.
    @ObservationIgnored private var mailboxReturn: [String: (box: String, nonce: String, at: Date)] = [:]
    /// Mac: where an iPhone's knock came from: that link's answer goes back there.
    @ObservationIgnored private var doorReturn: [String: (address: String, at: Date)] = [:]
    /// Mac: the carrier's addresses each iPhone's `out` link came from, when each was last linked, what is sprayed.
    @ObservationIgnored private var carriers: [String: P2PCarrierPorts] = P2PLinks.loadCarriers()
    @ObservationIgnored private var lastLinked: [String: Date] = [:]
    @ObservationIgnored private var sprayingFor: String?
    /// iPhone: each Mac's door from the internet, the links whose signals go through the door, the next knock's time.
    @ObservationIgnored private var doors: [String: String] = UserDefaults.standard.dictionary(forKey: P2PLinks.doorsKey) as? [String: String] ?? [:]
    @ObservationIgnored private var viaDoor: Set<Key> = []
    @ObservationIgnored private var nextKnock = Date.distantPast
    @ObservationIgnored private var knockFailures = 0
    /// iPhone: waiting for the Mac's answer to the last knock through iCloud.
    @ObservationIgnored private var knockWait: Task<Void, Never>?
    /// iPhone: when Wi‑Fi came, and when the Mac was last seen on it (no knocking while it may still show up there).
    @ObservationIgnored private var wifiSince: Date?
    @ObservationIgnored private var macSeenOnWiFi: Date?
    @ObservationIgnored private let launchedAt = Date()

    static let homeSilence: TimeInterval = 10
    /// The Mac's door: a fixed UDP port, so the router's mapping of it (its address from the internet) stays. A port
    /// forward to it on the router would let every knock in.
    static let doorPort = 41984
    /// Mac: how long after an iPhone was last linked the router is kept open for it, and how often.
    static let sprayFor: TimeInterval = 30 * 60
    static let sprayEvery: Double = 8
    /// iPhone: a link silent this long counts as dead for knocking (a shorter blip may still pass by itself; a Mac
    /// that quit for an update is back in a few seconds and needs the new link).
    static let knockAfterSilence: TimeInterval = 12
    static let knockTries = 8
    private static let doorsKey = "p2p.doors"
    private static let carriersKey = "p2p.carriers"

    init() {
        mailbox.checkAccount()
        network.onChange = { [weak self] in
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.routeMayHaveChanged() } }
        }
        #if os(iOS)
        // A link going silent sends no status: the way to the Mac is looked at again every 2 s, and whether to knock.
        Task { [weak self] in
            while true {
                try? await Task.sleep(for: .seconds(2))
                guard let self else { return }
                self.routeMayHaveChanged()
                self.considerKnock()
            }
        }
        #else
        mailbox.onKnock = { [weak self] payload, box in self?.mailboxKnock(payload, box: box) }
        // The door follows the sync host and the LAN interface; the router is kept open for an iPhone that is gone.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            while true {
                guard let self else { return }
                self.updateDoor()
                try? await Task.sleep(for: .seconds(5))
            }
        }
        #endif
    }

    var isAvailable: Bool {
        #if canImport(Go2RTC)
        return true
        #else
        return false
        #endif
    }

    func status(_ peer: String, _ kind: P2PLinkKind) -> P2PLinkStatus? { statuses[Key(peer: peer, kind: kind)] }

    func unavailableReason(_ peer: String, _ kind: P2PLinkKind) -> String? { unavailable[Key(peer: peer, kind: kind)] }

    func needsServer(_ peer: String, _ kind: P2PLinkKind) -> Bool { needsServer.contains(Key(peer: peer, kind: kind)) }

    /// Some link that may still carry pings (the background grace is asked for it).
    var hasAliveLinks: Bool { statuses.values.contains(where: \.isAlive) }

    /// iPhone: the ports to reach `peer` through the `out` link, while that link answers.
    func directRoute(to peer: String) -> DirectRoute? {
        let key = Key(peer: peer, kind: .out)
        guard let handle = links[key], let ports = handle.ports, let status = statuses[key],
              status.outcome() == .direct(stale: false) else { return nil }
        return ports
    }

    /// iPhone: the home network can't reach `peer` now: no Wi-Fi, or the Wi-Fi link that worked has not answered for
    /// `homeSilence` (leaving home with Wi-Fi still on but too weak). A shorter hiccup keeps everything at home.
    func homeNetworkLooksGone(to peer: String) -> Bool {
        #if os(iOS)
        if network.lanInterface == nil { return true }
        guard let lan = statuses[Key(peer: peer, kind: .lan)], lan.everConnected else { return false }
        switch lan.outcome() {
        case .lost: return true
        case .direct(stale: true): return (lan.silence(awakeSince: awakeSince) ?? 0) > Self.homeSilence
        case .direct(stale: false), .checking, .failed: return false
        }
        #else
        return false
        #endif
    }

    /// iPhone: the Mac's door from the internet, as its last signal said.
    func doorAddress(_ peer: String) -> String? { doors[peer] }

    /// The iPhone's sync link and picture go over the `out` link to `peer` now.
    func carriesStreams(to peer: String) -> Bool {
        statuses[Key(peer: peer, kind: .out)]?.carriesStreams == true
    }

    /// Tells `onRouteChange` when what `SyncClient` decides by has changed.
    private func routeMayHaveChanged() {
        guard let peer = lastPeer else { return }
        let route = "\(directRoute(to: peer) != nil) \(homeNetworkLooksGone(to: peer))"
        guard route != lastRoute else { return }
        lastRoute = route
        onRouteChange?()
    }

    /// The peers with any status, for the Mac's list.
    func hasAny(_ peer: String) -> Bool {
        P2PLinkKind.allCases.contains { statuses[Key(peer: peer, kind: $0)] != nil }
    }

    // MARK: - iPhone: offering side

    /// Linked to `peer` over sync (that host understands p2p): starts each link that doesn't answer now — never made,
    /// failed, or silent (Wi-Fi was off, the app was away): the sync link can carry a new offer again.
    func startLinks(to peer: String) {
        if let lastPeer, lastPeer != peer { closeLinks(peer: lastPeer) } // another Mac now
        lastPeer = peer
        // Just back from the background: whether the links come back by themselves is being watched
        // (`didBecomeActive`), which then sets up the dead ones.
        let watching = lastResume != nil && lastResume?.survived == nil
        for kind in P2PLinkKind.allCases {
            let key = Key(peer: peer, kind: kind)
            if links[key] != nil, let status = statuses[key] {
                if watching && status.everConnected { continue }
                // The sync link this call came over may be riding it: a silent one comes back or fails by itself.
                if status.carriesStreams && status.isAlive { continue }
                switch status.outcome() {
                case .checking, .direct(stale: false): continue
                case .direct(stale: true), .failed, .lost: break
                }
            }
            start(key)
        }
    }

    /// «Проверить ещё раз»: a link that still answers sets up a new session over its own channel (no sync link needed:
    /// away from home too); one that doesn't starts anew over the sync link, if there is one.
    func recheck(_ peer: String, syncLinked: Bool) {
        for kind in P2PLinkKind.allCases {
            let key = Key(peer: peer, kind: kind)
            if let handle = links[key], statuses[key]?.state == "connected" {
                handle.restart()
            } else if syncLinked {
                start(key)
            } else if links[key] != nil || statuses[key] != nil {
                needsServer.insert(key)
            }
        }
    }

    private func start(_ key: Key, viaDoor knock: Bool = false) {
        close(key, keepStatus: false)
        unavailable[key] = nil
        needsServer.remove(key)
        viaDoor.remove(key)
        if knock { viaDoor.insert(key) }
        guard isAvailable else { unavailable[key] = String(localized: "Not in this build"); return }
        var options = Options(role: "offer", label: key.kind.rawValue, stun: Self.stunServers)
        switch key.kind {
        case .lan:
            #if os(iOS)
            // Without Wi‑Fi there is no home-network link to check (it would go over cellular like `out`).
            guard let wifi = network.lanInterface else {
                unavailable[key] = String(localized: "No Wi‑Fi")
                return
            }
            options.interface = wifi
            #else
            options.interface = network.lanInterface ?? ""
            #endif
            options.interfaces = ["en"]
        case .out:
            #if os(iOS)
            guard let cellular = network.cellularInterface else {
                unavailable[key] = network.cellularProblem ?? String(localized: "No cellular data")
                print("[p2p] out: not checked, \(unavailable[key] ?? "")")
                return
            }
            options.interface = cellular
            options.noPrivateHost = true
            #else
            return
            #endif
        }
        // A knock's answer may take a while (the Mac's mailbox check, iCloud): its link waits for it.
        if knock { options.connectTimeout = 50 }
        open(key, options: options, offer: true, forward: key.kind == .out)
    }

    // MARK: - Mac: answering side

    /// An offer or answer from `peer` over the sync link (or through the door: `throughDoor`).
    func handle(_ signal: SyncP2PSignal, from peer: String, throughDoor: Bool = false) {
        guard let kind = P2PLinkKind(rawValue: signal.link) else { return }
        let key = Key(peer: peer, kind: kind)
        #if os(iOS)
        if let address = signal.door, doors[peer] != address {
            doors[peer] = address
            UserDefaults.standard.set(doors, forKey: Self.doorsKey)
            print("[p2p] door: the Mac's is \(address)")
        }
        #else
        // The answer goes back the way the offer came.
        if !throughDoor { doorReturn[peer] = nil }
        #endif
        #if os(macOS)
        // An offer over the sync link is a new link, unless it is a restart of the live one whose channel was down
        // (gen > 0): that one sets its new session up next to the current one.
        if let head = try? JSONDecoder().decode(SignalHead.self, from: Data(signal.payload.utf8)), head.type == "offer",
           !(head.gen > 0 && links[key] != nil && statuses[key].map { $0.isAlive || $0.outcome() == .checking } == true) {
            var options = Options(role: "answer", label: kind.rawValue, stun: Self.stunServers)
            options.interface = network.lanInterface ?? ""
            options.interfaces = ["en", "bridge"]
            options.noPrivateHost = kind == .out
            options.services = servicesProvider?()
            open(key, options: options, offer: false)
            if router == nil { probeRouter() }
        }
        #endif
        guard let handle = links[key] else { return }
        handle.take(signal.payload)
    }

    /// Asks the router whether it could map a port (read-only), in the background.
    func probeRouter() {
        #if canImport(Go2RTC) && os(macOS)
        guard !isProbingRouter else { return }
        isProbingRouter = true
        Task.detached {
            let json = MobileP2PProbeRouter()
            let result = try? JSONDecoder().decode(P2PRouterResult.self, from: Data(json.utf8))
            await MainActor.run {
                self.router = result
                self.isProbingRouter = false
                print("[p2p] router: \(json)")
            }
        }
        #endif
    }

    // MARK: - Both

    func closeLinks(peer: String) {
        for kind in P2PLinkKind.allCases { close(Key(peer: peer, kind: kind), keepStatus: false) }
    }

    func closeAll() {
        for key in Array(links.keys) { close(key, keepStatus: true) }
    }

    private func close(_ key: Key, keepStatus: Bool) {
        links.removeValue(forKey: key)?.close()
        reported.remove(key)
        if !keepStatus {
            statuses[key] = nil
            needsServer.remove(key)
        }
        routeMayHaveChanged()
    }

    private func open(_ key: Key, options: Options, offer: Bool, forward: Bool = false) {
        close(key, keepStatus: false)
        #if canImport(Go2RTC)
        let handle = Handle(key: key, owner: self)
        do {
            try handle.open(options)
            links[key] = handle
            if forward { handle.forward() }
            if offer { try handle.start() }
            print("[p2p] \(key.kind.rawValue): \(offer ? "offering" : "answering")"
                  + (options.interface.isEmpty ? "" : " on \(options.interface)"))
        } catch {
            print("[p2p] \(key.kind.rawValue): \(error.localizedDescription)")
            var status = P2PLinkStatus(label: key.kind.rawValue, state: "failed")
            status.error = error.localizedDescription
            statuses[key] = status
        }
        #endif
    }

    fileprivate func received(_ status: P2PLinkStatus, from handle: Handle) {
        guard links[handle.key] === handle else { return } // a link replaced meanwhile
        let key = handle.key
        let wasCarrying = statuses[key]?.carriesStreams == true
        statuses[key] = status
        if status.isAlive { needsServer.remove(key) }
        log(key, status)
        if key.kind == .out, status.outcome() == .direct(stale: false) {
            #if os(macOS)
            noteCarrier(key.peer, status.remote)
            #else
            if viaDoor.contains(key), knocking != nil {
                print("[p2p] out: up again through the Mac's door")
                knockWait?.cancel()
                knocking = nil
                knockFailures = 0
                nextKnock = .distantPast
            }
            #endif
        }
        if status.carriesStreams != wasCarrying {
            print("[p2p] \(key.kind.rawValue): " + (status.carriesStreams
                ? "carries the sync link and the picture"
                : "carries nothing now (\(Int((status.bytesIn ?? 0) / 1000)) KB in, \(Int((status.bytesOut ?? 0) / 1000)) KB out so far)"))
        }
        routeMayHaveChanged()
        if !reported.contains(key) {
            switch status.outcome() {
            // Works once a ping came back (its round trip goes into the bubble).
            case .direct where status.answered, .failed:
                reported.insert(key)
                onFirstResult?(key, status)
            case .direct, .checking, .lost:
                break
            }
        }
    }

    fileprivate func signal(_ payload: String, from handle: Handle) {
        guard links[handle.key] === handle else { return }
        let key = handle.key
        var signal = SyncP2PSignal(link: key.kind.rawValue, payload: payload)
        #if os(macOS)
        // Every signal tells the iPhone where the door is (it may knock there later, with no other way to the Mac).
        signal.door = doorStatus?.external
        if let back = doorReturn[key.peer], Date().timeIntervalSince(back.at) < 60 {
            sendThroughDoor(signal, to: back.address, peer: key.peer, .macToPhone)
            return
        }
        if let back = mailboxReturn[key.peer], Date().timeIntervalSince(back.at) < 60,
           let secret = pairingSecret?(key.peer), !secret.isEmpty,
           let sealed = try? P2PDoorSeal.seal(P2PDoorKnock(from: SyncIdentity.deviceID, signal: signal, nonce: back.nonce),
                                              secret: secret, .macToPhone) {
            mailbox.answer(sealed, box: back.box, nonce: back.nonce)
            return
        }
        #else
        if viaDoor.contains(key) {
            knockAway(signal, peer: key.peer)
            return
        }
        #endif
        let sent = sendSignal?(handle.key.peer, signal) ?? false
        if !sent {
            print("[p2p] \(handle.key.kind.rawValue): no link to the peer for the signal")
            needsServer.insert(handle.key)
        }
    }

    /// One line per change of what matters (not per pong).
    private func log(_ key: Key, _ status: P2PLinkStatus) {
        var line = status.state
        if let pair = status.pairText { line += ", \(pair)" }
        if status.restarts ?? 0 > 0 { line += ", restart \(status.gen ?? 0) took over" }
        if let error = status.error { line += ", \(error)" }
        guard lastLogged[key] != line else { return }
        lastLogged[key] = line
        var detail = line
        if let rtt = status.rtt, rtt > 0 { detail += String(format: ", %.0f ms", rtt) }
        if let nat = status.nat, status.state == "connecting" {
            detail += ", NAT \(nat.mapping) via \(nat.answeredServers.joined(separator: " "))"
        }
        if let local = status.local, let remote = status.remote, status.state == "connected" {
            detail += " (\(local.address ?? "?"):\(local.port ?? 0) ↔ \(remote.address ?? "?"):\(remote.port ?? 0))"
        }
        print("[p2p] \(key.kind.rawValue): \(detail)")
    }

    // MARK: - Door

    /// Seals a signal for the peer and sends it from the door to `address`, three times (datagrams get lost; the
    /// other side takes it once).
    private func sendThroughDoor(_ signal: SyncP2PSignal, to address: String, peer: String,
                                 _ direction: P2PDoorSeal.Direction) {
        guard let door, let secret = pairingSecret?(peer), !secret.isEmpty,
              let sealed = try? P2PDoorSeal.seal(P2PDoorKnock(from: SyncIdentity.deviceID, signal: signal),
                                                 secret: secret, direction) else {
            print("[p2p] door: nothing to send \(signal.link) to \(address) with")
            return
        }
        door.send(sealed, to: address, after: [0, 0.7, 2])
    }

    /// A datagram at the door: a knock from a paired iPhone (Mac) or the Mac's answer (iPhone); anything that
    /// doesn't open with a pairing key, or was seen before, is dropped.
    fileprivate func doorReceived(_ payload: Data, from address: String) {
        #if os(macOS)
        for peer in pairedPeers?() ?? [] {
            guard let secret = pairingSecret?(peer), !secret.isEmpty,
                  let knock = try? P2PDoorSeal.open(payload, secret: secret, .phoneToMac) else { continue }
            guard doorGuard.accept(knock), !predatesLiveLink(knock, peer: peer) else { return }
            print("[p2p] door: \(peer.prefix(8)) knocked from \(address) (\(knock.signal.link))")
            doorReturn[peer] = (address, Date())
            mailboxReturn[peer] = nil
            if let (ip, port) = Self.split(address) { noteCarrier(peer, P2PCandidate(type: "door", address: ip, port: port)) }
            handle(knock.signal, from: peer, throughDoor: true)
            return
        }
        #else
        guard let peer = knockTarget?() ?? lastPeer, let secret = pairingSecret?(peer),
              let knock = try? P2PDoorSeal.open(payload, secret: secret, .macToPhone), doorGuard.accept(knock) else { return }
        print("[p2p] door: the Mac answered from \(address)")
        handle(knock.signal, from: peer, throughDoor: true)
        #endif
    }

    fileprivate func doorChanged(_ status: P2PDoorStatus, from handle: DoorHandle) {
        guard door === handle else { return }
        doorStatus = status
    }

    private func closeDoor() {
        guard let door else { return }
        door.close()
        self.door = nil
        doorStatus = nil
        sprayingFor = nil
    }

    #if os(iOS)
    /// The new `out` link's offer to the Mac when nothing links to it: sealed once, through its door (if its address is
    /// known) and through the mailbox; the answer comes back the way that got through first.
    private func knockAway(_ signal: SyncP2PSignal, peer: String) {
        guard let secret = pairingSecret?(peer), !secret.isEmpty else { return }
        let knock = P2PDoorKnock(from: SyncIdentity.deviceID, signal: signal)
        guard let sealed = try? P2PDoorSeal.seal(knock, secret: secret, .phoneToMac) else { return }
        if let address = doors[peer], let door {
            print("[p2p] out: knocking at the Mac's door \(address)")
            door.send(sealed, to: address, after: [0, 0.7, 2])
        }
        guard mailbox.isUsable else { return }
        let box = P2PDoorSeal.boxID(secret: secret)
        let key = Key(peer: peer, kind: .out)
        let handle = links[key]
        knockWait?.cancel()
        knockWait = Task { [weak self] in
            guard let self, let knocked = await self.mailbox.post(sealed, box: box) else { return }
            print("[p2p] out: knocked through iCloud, waiting for the Mac's answer")
            let payload = await self.mailbox.answer(box: box, nonce: knock.nonce, timeout: 50)
            // The exchange is over either way: answered, no answer in time, or this wait called off.
            self.mailbox.discard(knocked)
            guard !Task.isCancelled else { return } // the link came up another way, or another knock replaced it
            guard let payload, let answer = try? P2PDoorSeal.open(payload, secret: secret, .macToPhone),
                  self.doorGuard.accept(answer) else {
                print("[p2p] out: no answer through iCloud")
                return
            }
            // Only for the link this knock offered: a later one (set up over sync, or another knock) has other keys.
            guard self.links[key] === handle else {
                print("[p2p] out: an answer to an older knock, dropped")
                return
            }
            print("[p2p] out: the Mac answered through iCloud")
            self.handle(answer.signal, from: peer, throughDoor: true)
        }
    }
    #endif

    #if os(macOS)
    /// A knock sent before the link that is up now (a late one from iCloud): answering it would replace that link
    /// with one nobody waits for (2026-11-16 19:04: a good link was lost that way).
    private func predatesLiveLink(_ knock: P2PDoorKnock, peer: String) -> Bool {
        guard let status = statuses[Key(peer: peer, kind: .out)], status.isAlive,
              let connected = status.connectedAt, connected > 0, knock.sent * 1000 < connected else { return false }
        print("[p2p] \(peer.prefix(8)): a knock from before the link that is up now, ignored")
        return true
    }

    /// A knock from the mailbox: opened with the key of the pair whose box it is in.
    private func mailboxKnock(_ payload: Data, box: String) {
        for peer in pairedPeers?() ?? [] {
            guard let secret = pairingSecret?(peer), !secret.isEmpty, P2PDoorSeal.boxID(secret: secret) == box else { continue }
            guard let knock = try? P2PDoorSeal.open(payload, secret: secret, .phoneToMac), doorGuard.accept(knock),
                  !predatesLiveLink(knock, peer: peer) else { return }
            print("[p2p] mailbox: \(peer.prefix(8)) knocked through iCloud (\(knock.signal.link))")
            mailboxReturn[peer] = (box, knock.nonce, Date())
            doorReturn[peer] = nil
            handle(knock.signal, from: peer, throughDoor: true)
            return
        }
    }
    #endif

    private static func split(_ address: String) -> (String, Int)? {
        guard let colon = address.lastIndex(of: ":"), let port = Int(address[address.index(after: colon)...]) else { return nil }
        return (String(address[..<colon]), port)
    }

    #if os(macOS)
    /// Every few seconds: the door is open while iPhones are let in (again on another LAN interface), and keeps the
    /// router open for the iPhone gone most recently, for `sprayFor` after it was last linked.
    private func updateDoor() {
        guard doorWanted?() == true, isAvailable else { closeDoor(); mailbox.watch([]); return }
        if mailbox.isUsable || mailbox.problem == nil {
            mailbox.watch(Set((pairedPeers?() ?? []).compactMap { peer in
                pairingSecret?(peer).flatMap { $0.isEmpty ? nil : P2PDoorSeal.boxID(secret: $0) }
            }))
        }
        let interface = network.lanInterface ?? ""
        if door?.interface != interface {
            closeDoor()
            door = DoorHandle.open(port: Self.doorPort, interface: interface, stun: Self.stunServers, owner: self)
        }
        guard let door else { return }
        let now = Date()
        for peer in carriers.keys where isPeerLinked?(peer) == true || directRouteFresh(peer) { lastLinked[peer] = now }
        let gone = carriers.compactMap { peer, carrier -> (peer: String, carrier: P2PCarrierPorts, at: Date)? in
            let linked = max(lastLinked[peer] ?? .distantPast, carrier.seen)
            guard now.timeIntervalSince(linked) < Self.sprayFor, isPeerLinked?(peer) != true, !directRouteFresh(peer),
                  carrier.band != nil, !carrier.ip.contains(":") else { return nil }
            return (peer, carrier, linked)
        }.max { $0.at < $1.at }
        let band = gone?.carrier.band
        mailbox.urgent = gone != nil
        let wanted = gone.flatMap { target in band.map { "\(target.carrier.ip):\($0.lowerBound)-\($0.upperBound)" } }
        guard wanted != sprayingFor else { return }
        sprayingFor = wanted
        if let gone, let band, let wanted {
            print("[p2p] door: keeping the router open for \(wanted) while \(gone.peer.prefix(8)) is away")
            door.spray(ip: gone.carrier.ip, ports: band, every: Self.sprayEvery)
        } else {
            print("[p2p] door: the router is not kept open now")
            door.spray(ip: "", ports: 0...0, every: 0)
        }
    }

    /// The `out` link to this iPhone answers now.
    private func directRouteFresh(_ peer: String) -> Bool {
        statuses[Key(peer: peer, kind: .out)]?.outcome() == .direct(stale: false)
    }

    /// The carrier's address an iPhone's link came from (public IPv4 only), kept for spraying.
    private func noteCarrier(_ peer: String, _ remote: P2PCandidate?) {
        guard let ip = remote?.address, let port = remote?.port, !ip.contains(":"), !P2PAddress.isPrivate(ip) else { return }
        var carrier = carriers[peer] ?? P2PCarrierPorts(ip: ip, ports: [], seen: .distantPast)
        let before = carrier
        carrier.add(ip: ip, port: port)
        carriers[peer] = carrier
        lastLinked[peer] = Date()
        if carrier.ip != before.ip || carrier.ports != before.ports {
            if let data = try? JSONEncoder().encode(carriers) { UserDefaults.standard.set(data, forKey: Self.carriersKey) }
        }
    }
    #endif

    private static func loadCarriers() -> [String: P2PCarrierPorts] {
        guard let data = UserDefaults.standard.data(forKey: carriersKey) else { return [:] }
        return (try? JSONDecoder().decode([String: P2PCarrierPorts].self, from: data)) ?? [:]
    }

    #if os(iOS)
    /// Every 2 s in the foreground: with no link to the Mac it rejoins on its own — not over the home network, not
    /// seen there, its `out` link gone, failed or silent for `knockAfterSilence` — a new `out` link is offered
    /// through the Mac's door (known from its last signals), at most every 15 s doubling to 2 min while it fails.
    private func considerKnock() {
        guard isAvailable, backgroundSince == nil, Date().timeIntervalSince(launchedAt) > 5 else { return }
        if isLinkedOverLAN?() == true {
            if door != nil { print("[p2p] door: home again, closed") }
            closeDoor()
            knocking = nil
            knockFailures = 0
            nextKnock = .distantPast
            return
        }
        guard let peer = knockTarget?() else { return }
        // Wi‑Fi up: the Mac may be on it (Bonjour takes a moment after Wi‑Fi comes, after the app is back): no knock
        // until it has had 15 s to show up (2026-11-16 19:04: a knock at home brought a late answer that broke the link).
        if network.lanInterface != nil {
            if wifiSince == nil { wifiSince = Date() }
            if seesOnLAN?(peer) == true { macSeenOnWiFi = Date() }
            let since = max(wifiSince ?? .distantPast, macSeenOnWiFi ?? .distantPast)
            if Date().timeIntervalSince(since) < 15 { return }
        } else {
            wifiSince = nil
        }
        guard seesOnLAN?(peer) != true, doors[peer] != nil || mailbox.isUsable,
              pairingSecret?(peer)?.isEmpty == false, let cellular = network.cellularInterface else { return }
        let key = Key(peer: peer, kind: .out)
        if links[key] != nil, let status = statuses[key] {
            switch status.outcome() {
            // A knock's link waits for its answer. One whose offer went over the sync link over Wi‑Fi — gone now — never
            // gets one (2026-11-16 19:04: it held the knock back for 30 s).
            case .checking: if viaDoor.contains(key) { return }
            case .direct(stale: false): return
            // Silent since the app came back, not since before it went: a link that was frozen with the app comes
            // back by itself within a ping or two once the app is.
            case .direct(stale: true): if (status.silence(awakeSince: awakeSince) ?? 0) < Self.knockAfterSilence { return }
            case .lost, .failed: break
            }
        }
        // A Mac that is off or asleep never answers: after `knockTries` the iPhone waits until the app is opened again.
        guard Date() >= nextKnock, knockFailures < Self.knockTries else { return }
        // A new socket for every knock, as the Mac's router is opened for (`P2PCarrierPorts`: the carrier's next
        // socket gets a port near the ones seen). One kept from an earlier knock may have lost its carrier mapping
        // while the app slept (2026-12-09 11:24–11:27: three knocks through the door opened at 10:50 never reached
        // the Mac; the first one from a new socket, after a relaunch, did at once).
        if doors[peer] != nil {
            closeDoor()
            door = DoorHandle.open(port: 0, interface: cellular, stun: [], owner: self)
        }
        guard door != nil || mailbox.isUsable else { return }
        lastPeer = peer
        knocking = peer
        print("[p2p] out: no link to the Mac and no home network: a new one through "
              + [doors[peer].map { "its door \($0)" }, mailbox.isUsable ? "iCloud" : nil].compactMap { $0 }.joined(separator: " and ")
              + (knockFailures > 0 ? " (try \(knockFailures + 1))" : ""))
        start(key, viaDoor: true)
        // One knock at a time: its link waits 50 s for the answer.
        nextKnock = Date().addingTimeInterval(min(120, max(52, 15 * pow(2, Double(knockFailures)))))
        knockFailures += 1
    }
    #endif

    // MARK: - Background (iPhone)

    func didEnterBackground() {
        backgroundSince = Date()
    }

    /// Back in the foreground: after a few seconds, which links answered since the return. `syncLinked`: the sync
    /// link to that peer is up over the home network, so a dead link can be set up anew; otherwise it waits for one
    /// (`needsServer`). A sync link through the direct link doesn't count: it can't carry the offer of its own link.
    func didBecomeActive(peer: String?, syncLinked: @escaping () -> Bool) {
        guard let since = backgroundSince else { return }
        backgroundSince = nil
        awakeSince = Date()
        knockFailures = 0
        nextKnock = .distantPast
        let back = Date()
        let away = back.timeIntervalSince(since)
        guard away > 2, let peer else { return }
        let alive = P2PLinkKind.allCases.filter { statuses[Key(peer: peer, kind: $0)]?.everConnected == true }
        guard !alive.isEmpty else { return }
        lastResume = Resume(at: back, away: away, survived: nil)
        print(String(format: "[p2p] back after %.0f s in the background", away))
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(8))
            guard let self, self.lastResume?.at == back else { return }
            var survived: [P2PLinkKind: Bool] = [:]
            for kind in alive {
                let key = Key(peer: peer, kind: kind)
                let pong = (self.statuses[key]?.lastPong ?? 0) / 1000
                survived[kind] = pong > back.timeIntervalSince1970
                print("[p2p] \(kind.rawValue): \(survived[kind] == true ? "survived" : "did not survive") \(Int(away)) s in the background")
                guard survived[kind] == false else { continue }
                // Not answering yet is not dead: the link keeps checking for FailedTimeout and comes back by itself
                // once the network does. One the sync link or the picture rides on stays: a new one's offer would
                // have to travel over it, and away from home there is no other way (2026-11-13: a 5 s cellular blip,
                // then this replaced the live link and the iPhone lost the Mac for good).
                if let status = self.statuses[key], status.isAlive, status.carriesStreams {
                    print("[p2p] \(kind.rawValue): kept, the sync link and the picture go over it")
                    continue
                }
                if syncLinked() { self.start(key) } else { self.needsServer.insert(key) }
            }
            self.lastResume?.survived = survived
        }
    }

    #if DEBUG
    /// `--demo-p2p[=failed|away]`: statuses as if the links had been made (UI checks, no network).
    func demo(peer: String, variant: String) {
        lastPeer = peer
        var lan = P2PLinkStatus(label: "lan", state: "connected")
        lan.local = P2PCandidate(type: "host", address: "192.168.100.231", port: 53_211)
        lan.remote = P2PCandidate(type: "host", address: "192.168.100.40", port: 61_002)
        lan.rtt = 4.2
        lan.rttMin = 2.9
        lan.connectedAt = Date().timeIntervalSince1970 * 1000 - 60_000
        lan.lastPong = Date().timeIntervalSince1970 * 1000 + 86_400_000 // stays fresh for a screenshot
        lan.nat = P2PNATResult(mapping: "independent", public: "203.0.113.7:15261")
        lan.peerNat = lan.nat
        var out = lan
        out.label = "out"
        out.local = P2PCandidate(type: "srflx", address: "198.51.100.20", port: 40_112)
        out.remote = P2PCandidate(type: "prflx", address: "203.0.113.7", port: 15_261)
        out.rtt = 48
        out.rttMin = 41
        out.nat = P2PNATResult(mapping: "dependent", public: "198.51.100.20:40112")
        #if os(macOS)
        swap(&out.nat, &out.peerNat)
        out.local = P2PCandidate(type: "srflx", address: "203.0.113.7", port: 15_261)
        out.remote = P2PCandidate(type: "prflx", address: "198.51.100.20", port: 40_112)
        router = P2PRouterResult(gateway: "192.168.100.1", pmp: .init(error: "no answer"), upnp: .init(error: "no answer"))
        #endif
        if variant == "failed" {
            out.state = "failed"
            out.connectedAt = nil
            out.local = nil
            out.remote = nil
            out.error = "no direct path"
        } else if variant == "away" {
            out.state = "failed"
            out.error = "ICE failed"
            needsServer.insert(Key(peer: peer, kind: .out))
            lan.state = "failed"
            lastResume = Resume(at: Date(), away: 95, survived: [.lan: false, .out: false])
        } else if variant == "checking" {
            out.state = "connecting"
            out.connectedAt = nil
            out.local = nil
            out.remote = nil
        }
        statuses[Key(peer: peer, kind: .lan)] = lan
        statuses[Key(peer: peer, kind: .out)] = out
    }
    #endif

    // MARK: - Go

    /// What Swift reads of a signal (`GoMobile/p2p` Signal).
    private struct SignalHead: Decodable {
        var type: String
        var gen: Int
    }

    /// The Go side's options (`GoMobile/p2p` Options).
    struct Options: Encodable {
        var role: String
        var label: String
        var stun: [String]
        var interface = ""
        var interfaces: [String] = []
        var noPrivateHost = false
        var pingInterval: Double = 2
        var connectTimeout: Double = 25
        var failedTimeout: Double = 600
        var services: [String: String]?
    }
}

/// One Go link with its events bridge.
@MainActor
private final class Handle {
    let key: P2PLinks.Key
    weak var owner: P2PLinks?
    /// The ports forwarded to the peer's services (iPhone, `out` link).
    private(set) var ports: P2PLinks.DirectRoute?
    #if canImport(Go2RTC)
    private var link: MobileP2PLink?
    private var bridge: Bridge?
    #endif

    init(key: P2PLinks.Key, owner: P2PLinks) {
        self.key = key
        self.owner = owner
    }

    #if canImport(Go2RTC)
    func open(_ options: P2PLinks.Options) throws {
        let json = String(decoding: try JSONEncoder().encode(options), as: UTF8.self)
        let bridge = Bridge(handle: self)
        var error: NSError?
        guard let link = MobileNewP2PLink(json, bridge, &error) else {
            throw error ?? CocoaError(.featureUnsupported)
        }
        self.link = link
        self.bridge = bridge
    }

    func start() throws { try link?.start() }

    /// Local ports for the Mac's sync listener and go2rtc, carried over this link (before `start`: they only answer
    /// once it is up).
    func forward() {
        guard let link else { return }
        let sync = link.forward("sync"), go2rtc = link.forward("go2rtc")
        if sync > 0, go2rtc > 0 { ports = P2PLinks.DirectRoute(sync: sync, go2rtc: go2rtc) }
    }

    func take(_ payload: String) {
        let link = self.link
        let kind = key.kind.rawValue
        // Setting a description waits on pion's own loop: not on the main thread.
        Task.detached {
            do { try link?.handleSignal(payload) } catch { print("[p2p] \(kind): \(error.localizedDescription)") }
        }
    }

    func restart() {
        let link = self.link
        Task.detached { try? link?.restart() }
    }

    func close() {
        let link = self.link
        self.link = nil
        bridge = nil
        Task.detached { link?.close() }
    }
    #else
    func close() {}
    func restart() {}
    func take(_ payload: String) {}
    #endif

    /// The newest status taken: one sent earlier but arriving later is dropped.
    private var lastSeq: UInt64 = 0

    fileprivate func received(state json: String) {
        guard let status = P2PLinkStatus.decode(json) else { return }
        if let seq = status.seq {
            guard seq > lastSeq else { return }
            lastSeq = seq
        }
        owner?.received(status, from: self)
    }

    fileprivate func received(signal payload: String) {
        owner?.signal(payload, from: self)
    }
}

#if canImport(Go2RTC)
/// The Go side's callbacks (on its goroutines), taken to the main actor.
private final class Bridge: NSObject, MobileP2PEventsProtocol {
    private weak var handle: Handle?

    init(handle: Handle) {
        self.handle = handle
    }

    // The main queue keeps them in order (a status must not overtake a newer one).
    func signal(_ message: String?) {
        guard let message else { return }
        DispatchQueue.main.async { [weak handle] in MainActor.assumeIsolated { handle?.received(signal: message) } }
    }

    func state(_ status: String?) {
        guard let status else { return }
        DispatchQueue.main.async { [weak handle] in MainActor.assumeIsolated { handle?.received(state: status) } }
    }
}
#endif

/// The Go door (`GoMobile/p2p` door.go) with its events bridge.
@MainActor
private final class DoorHandle {
    let interface: String
    weak var owner: P2PLinks?
    #if canImport(Go2RTC)
    private var door: MobileP2PDoor?
    private var bridge: DoorBridge?
    #endif

    private init(interface: String, owner: P2PLinks) {
        self.interface = interface
        self.owner = owner
    }

    /// Opens a door on `port` (0: any; taken if free, else any) bound to `interface`; nil when it can't.
    static func open(port: Int, interface: String, stun: [String], owner: P2PLinks) -> DoorHandle? {
        #if canImport(Go2RTC)
        struct Options: Encodable {
            var port: Int
            var interface: String
            var stun: [String]
            var keepAlive: Double
        }
        let handle = DoorHandle(interface: interface, owner: owner)
        let options = Options(port: port, interface: interface, stun: stun, keepAlive: stun.isEmpty ? -1 : 25)
        guard let json = try? JSONEncoder().encode(options) else { return nil }
        let bridge = DoorBridge(handle: handle)
        var error: NSError?
        guard let door = MobileNewP2PDoor(String(decoding: json, as: UTF8.self), bridge, &error) else {
            print("[p2p] door: \(error?.localizedDescription ?? "not opened")")
            return nil
        }
        handle.door = door
        handle.bridge = bridge
        if let status = P2PDoorStatus.decode(door.status()) {
            print("[p2p] door open on \(status.local)" + (interface.isEmpty ? "" : " (\(interface))"))
            owner.doorChanged(status, from: handle)
        }
        return handle
        #else
        return nil
        #endif
    }

    func send(_ data: Data, to address: String, after delays: [Double]) {
        #if canImport(Go2RTC)
        let door = self.door
        Task.detached {
            var waited = 0.0
            for delay in delays {
                if delay > waited { try? await Task.sleep(for: .seconds(delay - waited)) }
                waited = delay
                do { try door?.send(address, payload: data) } catch { print("[p2p] door: \(error.localizedDescription)") }
            }
        }
        #endif
    }

    func spray(ip: String, ports: ClosedRange<Int>, every: Double) {
        #if canImport(Go2RTC)
        do { try door?.spray(ip, from: ports.lowerBound, to: ports.upperBound, every: every) } catch {
            print("[p2p] door: \(error.localizedDescription)")
        }
        #endif
    }

    func close() {
        #if canImport(Go2RTC)
        let door = self.door
        self.door = nil
        bridge = nil
        Task.detached { door?.close() }
        #endif
    }

    fileprivate func received(_ payload: Data, from address: String) { owner?.doorReceived(payload, from: address) }

    fileprivate func received(state json: String) {
        guard let status = P2PDoorStatus.decode(json) else { return }
        owner?.doorChanged(status, from: self)
    }
}

#if canImport(Go2RTC)
private final class DoorBridge: NSObject, MobileP2PDoorEventsProtocol {
    private weak var handle: DoorHandle?

    init(handle: DoorHandle) {
        self.handle = handle
    }

    func datagram(_ from: String?, payload: Data?) {
        guard let from, let payload else { return }
        DispatchQueue.main.async { [weak handle] in MainActor.assumeIsolated { handle?.received(payload, from: from) } }
    }

    func state(_ status: String?) {
        guard let status else { return }
        DispatchQueue.main.async { [weak handle] in MainActor.assumeIsolated { handle?.received(state: status) } }
    }
}
#endif

/// Which interfaces the links bind to, from Network.framework: the iPhone's Wi-Fi and cellular ones (cellular can be
/// used while Wi-Fi is up, unless cellular data is off or not allowed for the app), the Mac's LAN one (Ethernet or
/// Wi-Fi; never a VPN tunnel, so the home router's NAT is the one tested).
final class P2PNetwork: @unchecked Sendable {
    private let queue = DispatchQueue(label: "p2p.network")
    private let lock = NSLock()
    private var monitors: [NWPathMonitor] = []
    private var _lan: String?
    private var _cellular: String?
    private var _cellularProblem: String?
    private var _onChange: (() -> Void)?
    /// Called (on its own queue) when an interface comes or goes.
    var onChange: (() -> Void)? {
        get { lock.withLock { _onChange } }
        set { lock.withLock { _onChange = newValue } }
    }

    var lanInterface: String? { lock.withLock { _lan } }
    var cellularInterface: String? { lock.withLock { _cellular } }
    var cellularProblem: String? { lock.withLock { _cellularProblem } }

    init() {
        #if os(iOS)
        watch(NWPathMonitor(requiredInterfaceType: .wifi)) { path, network in
            network._lan = path.status == .satisfied ? path.availableInterfaces.first { $0.type == .wifi }?.name : nil
        }
        watch(NWPathMonitor(requiredInterfaceType: .cellular)) { path, network in
            if path.status == .satisfied, let cellular = path.availableInterfaces.first(where: { $0.type == .cellular }) {
                network._cellular = cellular.name
                network._cellularProblem = nil
            } else {
                network._cellular = nil
                network._cellularProblem = path.unsatisfiedReason == .cellularDenied
                    ? String(localized: "Cellular data is off for Waiting Paws")
                    : String(localized: "No cellular data")
            }
        }
        #else
        watch(NWPathMonitor()) { path, network in
            network._lan = path.availableInterfaces.first { $0.type == .wiredEthernet || $0.type == .wifi }?.name
        }
        #endif
    }

    private func watch(_ monitor: NWPathMonitor, update: @escaping (NWPath, P2PNetwork) -> Void) {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let onChange = self.lock.withLock {
                update(path, self)
                return self._onChange
            }
            onChange?()
        }
        monitor.start(queue: queue)
        monitors.append(monitor)
    }
}

/// The direct link's mailbox in the app's public CloudKit database: the iPhone's knock (its new link's offer, sealed
/// with the pairing key) reaches the Mac this way when nothing else can — away from home, the app relaunched — and the
/// Mac's answer comes back the same way; then both sides punch through their NATs as at home (no port guessing).
///
/// Records: `P2PKnock` (iPhone → Mac) and `P2PAnswer` (Mac → iPhone), each with `box` (the pair's id from the pairing
/// secret, `P2PDoorSeal.boxID`) and `payload` (sealed, `P2PDoorSeal`). An answer is named after the knock's nonce, so the
/// iPhone fetches it by name; the Mac learns of a knock from a query subscription on `box` (a silent push) and also asks
/// every `pollEvery` seconds. Anyone can read the public database, so nothing in it is readable without the key.
///
/// Nothing stays there past its exchange: the iPhone deletes its knock once the Mac answered or the wait ended, the
/// Mac its answer `answerStays` after leaving it. Only a record's own device may delete it, so each keeps a list of
/// what it left (`P2PMailboxLeftovers`, on disk) and finishes it at the next launch if the app quit first.
@MainActor
final class P2PMailbox {
    static let containerID = "iCloud.su.comrade.waitingpaws"
    static let knockType = "P2PKnock"
    static let answerType = "P2PAnswer"
    /// The iPhone fetches an answer within its wait (`P2PLinks.knockAway`: 50 s after knocking).
    nonisolated static let answerStays: TimeInterval = 60
    /// A knock whose wait never ended (the app quit or crashed meanwhile) goes after this anyway.
    nonisolated static let knockStays: TimeInterval = 90
    static let pollEvery: TimeInterval = 20
    /// While an iPhone that was just linked is away (`urgent`): a knock is found within a few seconds even when the
    /// silent push is late (Apple delivers those when it likes; 2026-11-16 they never beat the 20 s poll).
    static let urgentPollEvery: TimeInterval = 3
    /// Mac: an iPhone is away right now (set by `P2PLinks.updateDoor`).
    var urgent = false

    /// Mac: a knock's sealed payload for the pair `box`.
    var onKnock: ((_ payload: Data, _ box: String) -> Void)?
    /// Why the mailbox can't be used now ("no iCloud account"); nil while it can, or before it was checked.
    private(set) var problem: String?

    private var database: CKDatabase?
    private var watched: Set<String> = []
    private var subscribed: Set<String> = []
    private var seen: Set<String> = []
    private var pollTask: Task<Void, Never>?

    /// What this device left in the mailbox and when each goes, kept in `defaults`.
    private let defaults: UserDefaults
    private static let leftoversKey = "p2p.mailbox.leftovers"
    private var leftovers: P2PMailboxLeftovers {
        didSet { defaults.set(try? JSONEncoder().encode(leftovers), forKey: Self.leftoversKey) }
    }
    private var sweeping: Task<Void, Never>?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        leftovers = defaults.data(forKey: Self.leftoversKey)
            .flatMap { try? JSONDecoder().decode(P2PMailboxLeftovers.self, from: $0) } ?? P2PMailboxLeftovers()
        // Builds before 2026-12-03 kept only the iPhone's last knock, deleted when the next one was left.
        if let old = defaults.string(forKey: "p2p.mailbox.lastKnock") {
            leftovers.add(old, at: Date())
            defaults.removeObject(forKey: "p2p.mailbox.lastKnock")
        }
        sweepSoon()
    }

    /// Not in previews and UI checks (no real iCloud there).
    var isUsable: Bool { !AppModel.isUIPreview && problem == nil }

    /// Whether this device is signed in to iCloud (writing to the public database needs it), for Settings.
    func checkAccount() {
        guard !AppModel.isUIPreview else { return }
        Task {
            do {
                let status = try await CKContainer(identifier: Self.containerID).accountStatus()
                problem = status == .available ? nil : String(localized: "No iCloud account")
            } catch {
                note(error, "account")
            }
        }
    }

    private func db() -> CKDatabase {
        if let database { return database }
        let database = CKContainer(identifier: Self.containerID).publicCloudDatabase
        self.database = database
        return database
    }

    private func note(_ error: Error, _ what: String) {
        if let ck = error as? CKError, ck.code == .notAuthenticated {
            if problem == nil { print("[p2p] mailbox: no iCloud account on this device") }
            problem = String(localized: "No iCloud account")
        } else {
            print("[p2p] mailbox: \(what): \(error.localizedDescription)")
        }
    }

    // MARK: Clearing up

    /// `name`, left in the mailbox by this device, goes `seconds` from now.
    private func leave(_ name: String, for seconds: TimeInterval) {
        leftovers.add(name, at: Date().addingTimeInterval(seconds))
        sweepSoon()
    }

    /// While anything is left: deletes what is due (looking every few seconds; after a failure, a minute later).
    private func sweepSoon() {
        guard sweeping == nil, !leftovers.isEmpty, !AppModel.isUIPreview else { return }
        sweeping = Task { [weak self] in
            while let next = self?.leftovers.next {
                let wait = next.timeIntervalSinceNow
                if wait > 0 {
                    try? await Task.sleep(for: .seconds(min(wait, 5)))
                } else if await self?.deleteDue() == false {
                    try? await Task.sleep(for: .seconds(60))
                }
            }
            self?.sweeping = nil
        }
    }

    /// Deletes the records due now; false when some could not be (offline, no iCloud account): they stay for later.
    private func deleteDue() async -> Bool {
        let names = leftovers.names(dueBy: Date())
        guard !names.isEmpty else { return true }
        do {
            let (_, results) = try await db().modifyRecords(saving: [], deleting: names.map { CKRecord.ID(recordName: $0) },
                                                            atomically: false)
            var gone: [String] = []
            for (id, result) in results {
                switch result {
                case .success:
                    gone.append(id.recordName)
                case .failure(let error as CKError) where error.code == .unknownItem || error.code == .permissionFailure:
                    gone.append(id.recordName) // already gone, or another account's (this device can never delete it)
                case .failure(let error):
                    note(error, "clearing up")
                }
            }
            leftovers.remove(gone)
            if !gone.isEmpty { print("[p2p] mailbox: cleared \(gone.count) record(s)") }
            return gone.count == names.count
        } catch {
            note(error, "clearing up")
            return false
        }
    }

    // MARK: iPhone

    /// Leaves a knock for the Mac; the record's name, for `discard` once the exchange is over (it goes after
    /// `knockStays` anyway, also if the app quits first).
    func post(_ payload: Data, box: String) async -> String? {
        let record = CKRecord(recordType: Self.knockType)
        record["box"] = box as NSString
        record["payload"] = payload as NSData
        let name = record.recordID.recordName
        leave(name, for: Self.knockStays)
        do {
            _ = try await db().save(record)
            problem = nil
            return name
        } catch {
            note(error, "knock")
            discard(name) // it may have been saved all the same (a wait called off mid-save)
            return nil
        }
    }

    /// The exchange a knock started is over (answered, no answer in time, or a link came up another way): its record goes.
    func discard(_ name: String) {
        leave(name, for: 0)
    }

    /// The Mac's answer to the knock `nonce`, asked for every 1.5 s until `timeout`.
    func answer(box: String, nonce: String, timeout: TimeInterval) async -> Data? {
        let id = CKRecord.ID(recordName: Self.answerName(box: box, nonce: nonce))
        let until = Date().addingTimeInterval(timeout)
        while Date() < until, !Task.isCancelled {
            do {
                let record = try await db().record(for: id)
                return record["payload"] as? Data
            } catch let error as CKError where error.code == .unknownItem {
                // Not there yet.
            } catch {
                note(error, "answer")
                if (error as? CKError)?.code == .notAuthenticated { return nil }
            }
            try? await Task.sleep(for: .seconds(1.5))
        }
        return nil
    }

    static func answerName(box: String, nonce: String) -> String { "a-\(box)-\(nonce)" }

    #if DEBUG
    /// `--ck-mailbox-check` (see `WaitingPawsApp.init`): runs `checkClearingUp`, then quits (1 when it failed).
    nonisolated static func runClearingUpCheck() -> Never {
        Task { @MainActor in exit(await checkClearingUp() ? 0 : 1) }
        while true { RunLoop.main.run(until: Date().addingTimeInterval(0.5)) }
    }

    /// In the database of this build (Development for Debug), a knock and an answer are left and cleared as in an
    /// exchange (the answer with a short stay), each step printed. Its list of leftovers lives in a defaults suite of its
    /// own, so the app's list is untouched.
    static func checkClearingUp() async -> Bool {
        let suite = "p2p-mailbox-check"
        guard let defaults = UserDefaults(suiteName: suite) else { return false }
        defaults.removePersistentDomain(forName: suite)
        defer { defaults.removePersistentDomain(forName: suite) }
        let mailbox = P2PMailbox(defaults: defaults)
        func there(_ name: String) async -> Bool? {
            do {
                _ = try await mailbox.db().record(for: CKRecord.ID(recordName: name))
                return true
            } catch let error as CKError where error.code == .unknownItem {
                return false
            } catch {
                print("[ck] check: \(name): \(error)")
                return nil
            }
        }
        func until(_ seconds: TimeInterval, _ done: () async -> Bool) async -> Bool {
            let end = Date().addingTimeInterval(seconds)
            while Date() < end {
                if await done() { return true }
                try? await Task.sleep(for: .seconds(0.5))
            }
            return await done()
        }
        let box = "check-\(UUID().uuidString.prefix(8))"

        guard let knock = await mailbox.post(Data("knock".utf8), box: box) else {
            print("[ck] check: the knock was not saved")
            return false
        }
        let knockThere = await there(knock) == true
        mailbox.discard(knock)
        let knockCleared = await until(20) { mailbox.leftovers.isEmpty }
        let knockGone = await there(knock) == false
        print("[ck] check: knock saved \(knockThere), discarded: list empty \(knockCleared), gone \(knockGone)")

        let answer = answerName(box: box, nonce: "check")
        mailbox.answer(Data("answer".utf8), box: box, nonce: "check", stays: 10)
        let answerThere = await until(8) { await there(answer) == true }
        let keptForItsStay = !mailbox.leftovers.isEmpty
        let answerCleared = await until(40) { mailbox.leftovers.isEmpty }
        let answerGone = await there(answer) == false
        print("[ck] check: answer saved \(answerThere), kept for its stay \(keptForItsStay), then list empty \(answerCleared), gone \(answerGone)")

        let passed = knockThere && knockCleared && knockGone && answerThere && keptForItsStay && answerCleared && answerGone
        print("[ck] check: \(passed ? "passed" : "FAILED")")
        return passed
    }

    /// `--ck-init-schema` (see `WaitingPawsApp.init`): blocks, then quits.
    nonisolated static func initDevelopmentSchema() -> Never {
        let database = CKContainer(identifier: containerID).publicCloudDatabase
        let done = DispatchSemaphore(value: 0)
        let records = [knockType, answerType].map { type in
            let record = CKRecord(recordType: type)
            record["box"] = "00000000000000000000000000000000" as NSString
            record["payload"] = Data([0]) as NSData
            return record
        }
        // Production refuses a query subscription until one of the same shape was made in Development and the schema
        // deployed again, even with nothing new in it (CKError 12 «attempting to create a subscription in a
        // production container»; Apple FB22867235).
        let subscription = CKQuerySubscription(recordType: knockType, predicate: NSPredicate(format: "box == %@", "00000000000000000000000000000000"),
                                               subscriptionID: "p2p-knock-schema", options: [.firesOnRecordCreation])
        let info = CKSubscription.NotificationInfo()
        info.shouldSendContentAvailable = true
        subscription.notificationInfo = info
        let subscribe = CKModifySubscriptionsOperation(subscriptionsToSave: [subscription], subscriptionIDsToDelete: nil)
        subscribe.modifySubscriptionsResultBlock = { result in print("[ck] subscription: \(result)") }
        database.add(subscribe)
        let save = CKModifyRecordsOperation(recordsToSave: records)
        save.addDependency(subscribe)
        save.modifyRecordsResultBlock = { result in
            print("[ck] saved: \(result)")
            let delete = CKModifyRecordsOperation(recordIDsToDelete: records.map(\.recordID))
            delete.modifyRecordsResultBlock = { result in
                print("[ck] deleted: \(result)")
                done.signal()
            }
            database.add(delete)
        }
        database.add(save)
        _ = done.wait(timeout: .now() + 60)
        exit(0)
    }
    #endif

    // MARK: Mac

    /// The pairs to take knocks for: a subscription for each (silent push), and a poll as well.
    func watch(_ boxes: Set<String>) {
        guard boxes != watched else { return }
        watched = boxes
        // As everywhere here: no iCloud in previews and UI checks (an unsigned copy is stopped for asking).
        guard !AppModel.isUIPreview else { return }
        for box in boxes.subtracting(subscribed) { subscribe(box) }
        if boxes.isEmpty {
            pollTask?.cancel()
            pollTask = nil
        } else if pollTask == nil {
            pollTask = Task { [weak self] in
                var polledAt = Date.distantPast
                while !Task.isCancelled {
                    guard let self else { return }
                    let every = self.urgent ? Self.urgentPollEvery : Self.pollEvery
                    if Date().timeIntervalSince(polledAt) >= every {
                        polledAt = Date()
                        await self.poll()
                    }
                    try? await Task.sleep(for: .seconds(1))
                }
            }
        }
    }

    private func subscribe(_ box: String) {
        let subscription = CKQuerySubscription(recordType: Self.knockType, predicate: NSPredicate(format: "box == %@", box),
                                               subscriptionID: "p2p-knock-\(box)", options: [.firesOnRecordCreation])
        let info = CKSubscription.NotificationInfo()
        info.shouldSendContentAvailable = true
        subscription.notificationInfo = info
        Task {
            do {
                _ = try await db().save(subscription)
                subscribed.insert(box)
                print("[p2p] mailbox: subscribed for knocks (\(box.prefix(6)))")
            } catch {
                note(error, "subscription")
            }
        }
    }

    /// A silent push from the subscription: the knock it names is fetched at once.
    func handlePush(_ userInfo: [AnyHashable: Any]) {
        guard let notification = CKNotification(fromRemoteNotificationDictionary: userInfo) as? CKQueryNotification,
              let id = notification.recordID else { return }
        Task {
            do {
                let record = try await db().record(for: id)
                take(record)
            } catch {
                note(error, "pushed knock")
            }
        }
    }

    private func poll() async {
        guard !watched.isEmpty else { return }
        let query = CKQuery(recordType: Self.knockType, predicate: NSPredicate(format: "box IN %@", Array(watched)))
        do {
            let (results, _) = try await db().records(matching: query, resultsLimit: 20)
            problem = nil
            for case let (_, .success(record)) in results { take(record) }
        } catch {
            note(error, "poll")
        }
    }

    private func take(_ record: CKRecord) {
        let name = record.recordID.recordName
        guard !seen.contains(name), let box = record["box"] as? String, watched.contains(box),
              let payload = record["payload"] as? Data else { return }
        seen.insert(name)
        // Old knocks stay until their iPhone knocks again; the guard drops them by their time.
        if let created = record.creationDate, Date().timeIntervalSince(created) > P2PDoorGuard.window { return }
        onKnock?(payload, box)
    }

    /// Leaves the answer to the knock `nonce`, for `stays` seconds (`answerStays`).
    func answer(_ payload: Data, box: String, nonce: String, stays: TimeInterval = answerStays) {
        let record = CKRecord(recordType: Self.answerType, recordID: CKRecord.ID(recordName: Self.answerName(box: box, nonce: nonce)))
        record["box"] = box as NSString
        record["payload"] = payload as NSData
        leave(record.recordID.recordName, for: stays)
        Task {
            do {
                _ = try await db().save(record)
                print("[p2p] mailbox: answered (\(box.prefix(6)))")
            } catch {
                note(error, "answer")
            }
        }
    }
}
