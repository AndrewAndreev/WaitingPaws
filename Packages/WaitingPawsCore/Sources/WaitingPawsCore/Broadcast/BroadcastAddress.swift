import Foundation

/// «Эфир в Telegram»: where the Mac publishes the camera — the server's address and the stream key that Telegram shows
/// under «Трансляция» → «Начать с помощью…» («rtmps://dc4-1.rtmp.t.me/s/» and «1234567890:AbCd…»). The key is a secret
/// (with it anyone can stream into the channel), and Telegram gives a new one for every live stream.
public enum BroadcastAddress {
    /// What a paste held.
    public struct Paste: Equatable {
        /// The server's address, «rtmps://host/app/» (always ending in a slash).
        public var server: String?
        public var key: String?
        public var problem: Problem?

        public init(server: String? = nil, key: String? = nil, problem: Problem? = nil) {
            self.server = server
            self.key = key
            self.problem = problem
        }
    }

    public enum Problem: Equatable {
        /// Nothing (or only spaces) to paste.
        case empty
        /// A web link or some text, not an RTMP address or a key.
        case notAKey
        /// The key with spaces or line breaks inside: more than the key was copied.
        case spaces
        /// An RTMP address without its server (rtmps:///…).
        case badServer
    }

    /// Reads a paste: the server's address, the key, or both — Telegram's two lines copied together, or the address
    /// with the key after it («rtmps://dc4-1.rtmp.t.me/s/1234:Ab…», as OBS shows a whole stream URL).
    public static func parse(_ text: String) -> Paste {
        let tokens = text.split(whereSeparator: { $0.isWhitespace || $0.isNewline }).map(String.init)
        guard !tokens.isEmpty else { return Paste(problem: .empty) }
        var paste = Paste()
        var rest: [String] = []
        for token in tokens {
            let lower = token.lowercased()
            if lower.hasPrefix("rtmp://") || lower.hasPrefix("rtmps://") {
                guard paste.server == nil, let split = splitURL(token) else { return Paste(problem: .badServer) }
                paste.server = split.server
                if let key = split.key { rest.append(key) }
            } else if lower.contains("://") || lower.hasPrefix("t.me/") || lower.hasPrefix("www.") {
                return Paste(problem: .notAKey)
            } else {
                rest.append(token)
            }
        }
        // «URL сервера» and «Ключ трансляции» copied together with their titles: the titles' words are no keys.
        let keys = rest.filter(looksLikeKey)
        if keys.count == 1 {
            paste.key = keys[0]
        } else if keys.count > 1 {
            // A key broken by a space or a line break, or several things copied at once.
            return Paste(problem: .spaces)
        } else if paste.server == nil {
            return Paste(problem: .notAKey)
        }
        return paste
    }

    /// The address and the key in one URL for the publisher.
    public static func url(server: String, key: String) -> String {
        (server.hasSuffix("/") ? server : server + "/") + key
    }

    /// The key as the app shows it: its first and last two characters («12••••St»), enough to compare with the key in
    /// Telegram, not enough to stream with.
    public static func fingerprint(_ key: String) -> String {
        guard key.count >= 8 else { return "••••" }
        return String(key.prefix(2)) + "••••" + String(key.suffix(2))
    }

    /// Telegram's keys: digits, a colon, then letters, digits, `-` and `_`.
    public static func isTelegramKey(_ key: String) -> Bool {
        guard let colon = key.firstIndex(of: ":") else { return false }
        let head = key[..<colon], tail = key[key.index(after: colon)...]
        return !head.isEmpty && head.allSatisfy(\.isASCIIDigit) && tail.count >= 8
            && tail.allSatisfy { $0.isASCIIAlphanumeric || $0 == "-" || $0 == "_" }
    }

    /// A Telegram server: «*.rtmp.t.me».
    public static func isTelegramServer(_ server: String) -> Bool {
        URLComponents(string: server)?.host?.lowercased().hasSuffix(".t.me") ?? false
    }

    /// The server's host, for the UI («dc4-1.rtmp.t.me»).
    public static func host(of server: String) -> String? {
        URLComponents(string: server)?.host
    }

    // MARK: -

    /// Any service's key: one word of letters, digits and `:-_.=?&` (a stream key may carry a query), 8–256 long.
    static func looksLikeKey(_ token: String) -> Bool {
        (8...256).contains(token.count)
            && token.allSatisfy { $0.isASCIIAlphanumeric || ":-_.=?&".contains($0) }
            && token.contains(where: \.isASCIIDigit)
    }

    /// «rtmps://host/app/key» → the server «rtmps://host/app/» and the key; «rtmps://host/app» alone → the server.
    static func splitURL(_ text: String) -> (server: String, key: String?)? {
        guard let schemeEnd = text.range(of: "://") else { return nil }
        let scheme = text[..<schemeEnd.lowerBound].lowercased()
        let rest = text[schemeEnd.upperBound...]
        let parts = rest.split(separator: "/", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
        guard let host = parts.first, !host.isEmpty, !host.contains("@") else { return nil }
        let app = parts.count > 1 ? parts[1] : ""
        let key = parts.count > 2 ? parts[2].trimmingCharacters(in: CharacterSet(charactersIn: "/")) : ""
        let server = "\(scheme)://\(host)/" + (app.isEmpty ? "" : app + "/")
        return (server, key.isEmpty ? nil : key)
    }
}

private extension Character {
    var isASCIIDigit: Bool { isASCII && isNumber }
    var isASCIIAlphanumeric: Bool { isASCII && (isLetter || isNumber) }
}
