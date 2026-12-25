import Foundation

/// The two servers an install can know while the household moves to the new one. When the old
/// server is retired, everything named `old` goes, with `OldServer.swift`.
enum ServerSide: String, Sendable {
    case old, new

    var other: ServerSide { self == .old ? .new : .old }
}

/// Which server an install that knows both follows.
///
/// The new server says whether it has started (`GET /api/started`). The install stays with the old
/// one until it hears yes, and goes back when it hears no. An error, a time-out or any other page
/// changes nothing. A parent can also change sides by hand. That holds until the new server says
/// something else than it did last.
struct ServerInCharge: Sendable {
    private static let sideKey = "server.side.v1"
    private static let heardKey = "server.heardStarted.v1"

    var defaultsSuite: String?
    private var defaults: UserDefaults { defaultsSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard }

    /// The side to follow when both are known.
    private(set) var side: ServerSide {
        get { defaults.string(forKey: Self.sideKey).flatMap(ServerSide.init) ?? .old }
        nonmutating set { defaults.set(newValue.rawValue, forKey: Self.sideKey) }
    }

    /// The new server's answer. Returns whether the install changes sides.
    func heard(started: Bool) -> Bool {
        guard defaults.object(forKey: Self.heardKey) as? Bool != started else { return false }
        defaults.set(started, forKey: Self.heardKey)
        let before = side
        side = started ? .new : .old
        return side != before
    }

    /// A parent's choice, on this device.
    func choose(_ side: ServerSide) { self.side = side }

    /// Paired with a new server again: its next answer counts, whatever the last one was.
    func forgetAnswer() { defaults.removeObject(forKey: Self.heardKey) }

    func forget() {
        forgetAnswer()
        defaults.removeObject(forKey: Self.sideKey)
    }

    /// Asks the new server whether it has started. Nil for anything but its own answer. `headers`
    /// name the household: a device's ID or a phone's bearer token. No signature is needed.
    static func ask(_ origin: URL, headers: [String: String], session: URLSession = .shared) async -> Bool? {
        struct Answer: Decodable { var started: Bool }
        // Short: a caller woken in the background waits for it.
        var request = URLRequest(url: origin.appending(path: "api/started"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        guard let (data, response) = try? await session.data(for: request), (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return (try? JSONDecoder().decode(Answer.self, from: data))?.started
    }
}
