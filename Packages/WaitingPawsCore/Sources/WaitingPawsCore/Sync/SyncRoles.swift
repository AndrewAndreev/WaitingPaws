import Foundation

/// Which of the iPhones linked to a host runs the training: the main one marks the exits, the others only watch
/// (`SyncState.controllerID`). The main one is the earliest linked, or the one chosen on the host («Сделать основным»).
///
/// It stays the main one while its link is down: the others keep watching, and it runs the training again once it is
/// back. Before 1.7.27 the role went to the next iPhone at every drop, and the first came back view-only. The role is
/// free again when that iPhone left by itself («Отключиться»), was forgotten, or, with no training running, stayed away
/// for `idleHold`.
public struct SyncRoles: Equatable {
    /// An iPhone linked right now.
    public struct Linked: Equatable {
        public var id: String
        /// Its build knows `SyncFeature.roles`; an older one can't be told to only watch.
        public var knowsRoles: Bool

        public init(id: String, knowsRoles: Bool) {
            self.id = id
            self.knowsRoles = knowsRoles
        }
    }

    /// How long an iPhone that dropped off keeps the role with no training running; a running training has no limit.
    public static let idleHold: TimeInterval = 600

    /// The iPhone that runs the training, linked or not; nil until one links.
    public private(set) var mainID: String?
    /// What the iPhones are told (`SyncState.controllerID`): nil while every one of them may run the training.
    public private(set) var controllerID: String?
    /// Since when the main iPhone has been off the link; nil while it is linked.
    public private(set) var mainAwaySince: Date?
    private var mainKnowsRoles = false

    public init() {}

    /// The main iPhone's link is down and the others wait for it.
    public var isMainAway: Bool { controllerID != nil && mainAwaySince != nil }

    /// After every change of the links and on every tick (`idleHold` runs out by itself). `linked`: earliest first.
    public mutating func update(linked: [Linked], trainingRuns: Bool, now: Date = Date()) {
        if let main = linked.first(where: { $0.id == mainID }) {
            mainAwaySince = nil
            mainKnowsRoles = main.knowsRoles
        } else if mainID != nil {
            let since = mainAwaySince ?? now
            mainAwaySince = since
            // An older build never shared the training by roles: nothing to keep for it.
            if !mainKnowsRoles || (!trainingRuns && now.timeIntervalSince(since) >= Self.idleHold) { release() }
        }
        if mainID == nil, let first = linked.first {
            mainID = first.id
            mainKnowsRoles = first.knowsRoles
        }
        let others = linked.contains { $0.id != mainID }
        controllerID = others && mainKnowsRoles && linked.allSatisfy(\.knowsRoles) ? mainID : nil
    }

    /// «Сделать основным» on the host; `update` follows.
    public mutating func choose(_ id: String) {
        mainID = id
        mainAwaySince = nil
    }

    /// That iPhone left by itself («Отключиться») or was forgotten: the role is free. `update` follows.
    public mutating func leave(_ id: String) {
        if mainID == id { release() }
    }

    private mutating func release() {
        mainID = nil
        mainAwaySince = nil
        mainKnowsRoles = false
    }
}
