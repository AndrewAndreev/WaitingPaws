import Foundation

/// The parts of a recording on disk. A recording starts in its main file in `Recordings`; every camera switch, stream
/// drop-out or re-registered stream starts the next part, `Recordings/.parts/<main>-part<N>.mp4`, and the parts are
/// joined into the main file when the recording stops. An app that crashed (or was closed before the join ended) leaves
/// them there: `leftovers` finds them at the next launch, `placement` says where each one goes in the joined video.
public enum RecordingParts {
    public static let directoryName = ".parts"

    /// «<main>-part<N>.mp4» for the main file «<main>.mp4».
    public static func partName(main: String, number: Int) -> String {
        "\(stem(main))-part\(number).mp4"
    }

    /// N of «<main>-part<N>.mp4», nil for any other file. A second recording of the same minute is «<main>-2.mp4»:
    /// its parts are «<main>-2-part<N>.mp4», which never match «<main>».
    public static func partNumber(_ name: String, main: String) -> Int? {
        guard name.lowercased().hasSuffix(".mp4") else { return nil }
        let prefix = stem(main) + "-part"
        let partStem = String(name.dropLast(4))
        guard partStem.hasPrefix(prefix) else { return nil }
        let digits = partStem.dropFirst(prefix.count)
        guard !digits.isEmpty, digits.allSatisfy({ $0.isASCII && $0.isNumber }), let number = Int(digits), number >= 2 else { return nil }
        return number
    }

    /// The list of a recording's parts next to them, «<main>.json» in `.parts`: written as parts begin, read when the
    /// app recovers them after a crash, removed with them.
    public static func manifestName(main: String) -> String {
        "\(stem(main)).json"
    }

    /// A recording whose parts were never joined into its main file.
    public struct Leftover: Equatable {
        /// The main file's name (in `Recordings`).
        public let main: String
        /// Its parts' names (in `.parts`), in order.
        public let parts: [String]

        public init(main: String, parts: [String]) {
            self.main = main
            self.parts = parts
        }
    }

    /// The recordings among `recordings` (file names in `Recordings`) that have parts among `parts` (names in
    /// `.parts`), newest name first, leaving out `excluding` (the one being recorded) and those whose recovery already
    /// failed once (`failed`: it would only fail again at every launch). Parts without their main file are left alone.
    public static func leftovers(recordings: [String], parts: [String], excluding: Set<String> = [],
                                 failed: Set<String> = []) -> [Leftover] {
        recordings
            .filter { $0.lowercased().hasSuffix(".mp4") && !excluding.contains($0) && !failed.contains($0) }
            .sorted(by: >)
            .compactMap { main in
                let mine = parts
                    .compactMap { name in partNumber(name, main: main).map { (name, $0) } }
                    .sorted { $0.1 < $1.1 }
                    .map(\.0)
                return mine.isEmpty ? nil : Leftover(main: main, parts: mine)
            }
    }

    /// Where one file of a recording begins.
    public struct Placed: Equatable {
        public let file: String
        /// When the part was asked for.
        public let startedAt: Date
        /// When its first frame arrived (the camera's next keyframe), if known.
        public let mediaStartedAt: Date?

        public init(file: String, startedAt: Date, mediaStartedAt: Date? = nil) {
            self.file = file
            self.startedAt = startedAt
            self.mediaStartedAt = mediaStartedAt
        }
    }

    /// The longest a camera may plausibly have been away between two parts: a later part dated past it was copied (or
    /// its dates otherwise lost), not recorded then.
    public static let longestGap: TimeInterval = 10 * 60

    /// The main file and then the parts of `leftover`, each with its times: from the manifest when it lists the file
    /// (exact), else from the file's creation date (when the part was asked for: the video starts up to a keyframe
    /// interval later, so the joins may be a second or two off). Dates that cannot be a recording's (a part begun
    /// before the one it follows, or long after that one was last written: files copied elsewhere get new dates) give
    /// every file the main one's time instead: the join then puts the parts one after another, in their order, without
    /// the pauses between them. Nil when a file has no time at all.
    public static func placement(of leftover: Leftover, manifest: Manifest?, created: [String: Date],
                                 modified: [String: Date] = [:]) -> [Placed]? {
        var placed: [Placed] = []
        var datesHold = true
        for file in [leftover.main] + leftover.parts {
            if let listed = manifest?.parts.first(where: { $0.file == file }) {
                placed.append(Placed(file: file, startedAt: listed.startedAt, mediaStartedAt: listed.mediaStartedAt))
            } else if let date = created[file] {
                if let previous = placed.last {
                    if date < previous.startedAt { datesHold = false }
                    if let end = modified[previous.file], date > end.addingTimeInterval(longestGap) { datesHold = false }
                }
                placed.append(Placed(file: file, startedAt: date))
            } else {
                return nil
            }
        }
        guard datesHold || placed.isEmpty else {
            let start = placed[0].startedAt
            return placed.map { Placed(file: $0.file, startedAt: start) }
        }
        return placed
    }

    /// Whether `placed` came out of `placement` one after another (its dates did not hold).
    public static func isSequential(_ placed: [Placed]) -> Bool {
        placed.count > 1 && placed.allSatisfy { $0.startedAt == placed[0].startedAt && $0.mediaStartedAt == nil }
    }

    /// «<main>.json»: the recording's files as they began, so a recovery puts each part at its own time.
    public struct Manifest: Codable, Equatable {
        public struct Part: Codable, Equatable {
            public var file: String
            public var startedAt: Date
            public var mediaStartedAt: Date?

            public init(file: String, startedAt: Date, mediaStartedAt: Date? = nil) {
                self.file = file
                self.startedAt = startedAt
                self.mediaStartedAt = mediaStartedAt
            }
        }

        /// The main file first, then the parts in order.
        public var parts: [Part]
        /// Recovering these parts failed (a part with video could not be read): not tried again at the next launch.
        public var recoveryFailed: Bool?

        public init(parts: [Part], recoveryFailed: Bool? = nil) {
            self.parts = parts
            self.recoveryFailed = recoveryFailed
        }

        /// Default date coding (seconds as a double): the times to a fraction of a second, unlike ISO 8601.
        public func encoded() throws -> Data {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            return try encoder.encode(self)
        }

        public static func decoded(from data: Data) -> Manifest? {
            try? JSONDecoder().decode(Manifest.self, from: data)
        }
    }

    private static func stem(_ name: String) -> String {
        name.lowercased().hasSuffix(".mp4") ? String(name.dropLast(4)) : name
    }
}
