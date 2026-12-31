import Foundation

/// The two servers an install can know while the household moves to the new one. When the old
/// server is retired, everything named `old` goes, with `OldServer.swift`.
enum ServerSide: String, Sendable {
    case old, new

    var other: ServerSide { self == .old ? .new : .old }

    /// The old server is on the home network; the new one is on the internet.
    var unreachableMessage: String {
        switch self {
        case .old: "Can't reach \(AppName.text). Are you home or on the VPN?"
        case .new: "Can't reach \(AppName.text). Check this device's internet connection."
        }
    }
}

/// Which server an install that knows both follows.
///
/// The new server says whether it has started (`GET /api/started`). The install stays with the old
/// one until it hears yes, and goes back when it hears no. An error, a time-out or any other page
/// changes nothing. A parent can also change sides by hand. That holds until the new server says
/// something else than it did last.
struct ServerInCharge: Sendable {
    /// The child's device and the parent's phone each remember their own.
    var prefix = ""
    private var sideKey: String { prefix + "server.side.v1" }
    private var heardKey: String { prefix + "server.heardStarted.v1" }

    var defaultsSuite: String?
    private var defaults: UserDefaults { defaultsSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard }

    /// The side to follow when both are known.
    private(set) var side: ServerSide {
        get { defaults.string(forKey: sideKey).flatMap(ServerSide.init) ?? .old }
        nonmutating set { defaults.set(newValue.rawValue, forKey: sideKey) }
    }

    /// The side to follow, given which servers are known. Knowing one, it's that one.
    func side(old: Bool, new: Bool) -> ServerSide {
        switch (old, new) {
        case (true, true): side
        case (false, true): .new
        default: .old
        }
    }

    /// The new server's answer. Returns whether the install changes sides.
    func heard(started: Bool) -> Bool {
        guard defaults.object(forKey: heardKey) as? Bool != started else { return false }
        defaults.set(started, forKey: heardKey)
        let before = side
        side = started ? .new : .old
        return side != before
    }

    /// A parent's choice, on this device.
    func choose(_ side: ServerSide) { self.side = side }

    /// Paired with a new server again: its next answer counts, whatever the last one was.
    func forgetAnswer() { defaults.removeObject(forKey: heardKey) }

    func forget() {
        forgetAnswer()
        defaults.removeObject(forKey: sideKey)
    }

    /// Asks the new server whether it has started. Nil for anything but its own answer. `headers`
    /// name the household: a device's ID or a phone's bearer token. No signature is needed.
    static func ask(_ origin: URL, headers: [String: String], session: URLSession = .shared) async -> Bool? {
        struct Answer: Decodable { var started: Bool }
        // Short: a caller woken in the background waits for it.
        var request = URLRequest(url: origin.appending(path: "api/started"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        guard let (data, response) = try? await session.answer(to: request), (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return (try? JSONDecoder().decode(Answer.self, from: data))?.started
    }

    /// Which of the two servers is at an address. Only the new one knows `/api/started`: without a
    /// credential it answers its own 401. The old one answers 404 without a code of OpenCozy's.
    static func side(of origin: URL, session: URLSession = .shared) async throws -> ServerSide {
        do {
            _ = try await APITransport(baseURL: origin, auth: .none, session: session).send("GET", "started")
            return .new
        } catch APIError.server(_, _, _?) {
            return .new
        } catch APIError.server(404, _, nil) {
            return .old
        }
    }
}
