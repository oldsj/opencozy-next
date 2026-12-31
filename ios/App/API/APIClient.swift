import Foundation

enum APIError: Error, Equatable, LocalizedError {
    /// The server answered with a status and an `{ "error": { "code", "message" } }`
    /// body (`message` is safe to show). `code` is nil when the answer isn't OpenCozy's: an error
    /// page from Cloudflare, or a hotel's Wi-Fi sign-in page.
    case server(status: Int, message: String, code: String? = nil)
    /// No usable response (offline, timeout, TLS, …). Safe to retry.
    case transport(String)
    case decoding(String)
    case notConfigured

    var errorDescription: String? {
        switch self {
        case .server(let status, let message, _): "\(message) (\(status))"
        case .transport(let message): "Can't reach \(AppName.text): \(message)"
        case .decoding(let message): "Unexpected response from \(AppName.text): \(message)"
        case .notConfigured: "A parent needs to finish setup."
        }
    }

    /// Whether a command with the same request ID should be retried later.
    /// 5xx (including 503), transport failures and answers that aren't OpenCozy's may not have
    /// been recorded.
    var isRetryable: Bool {
        switch self {
        case .transport: true
        case .server(let status, _, let code): status >= 500 || code == nil
        case .decoding, .notConfigured: false
        }
    }

    /// OpenCozy itself refuses this device: its own JSON error, with the code that belongs to the
    /// status. Only this locks. Any other 401 or 403 says nothing about the device.
    var isRefusal: Bool {
        guard case .server(let status, _, let code) = self else { return false }
        return (status == 401 && code == "unauthorized") || (status == 403 && code == "forbidden")
    }
}

/// The calls the kid device makes natively. Everything else (Today, rewards,
/// redeeming) happens in the web view. A protocol so tests can use fixtures.
protocol OpenCozyAPI: Sendable {
    /// This device, its current child and the server's time.
    func device() async throws -> DeviceInfo
    /// The child's iPad time, and the local time it arrived, for clock-skew correction.
    func screenTime(childId: String) async throws -> (ScreenTime, receivedAt: Date)
    /// A one-time URL that signs the web view in as this device's child.
    func webSession() async throws -> DeviceWebSession
    /// Sends shield events recorded offline; returns the IDs the server holds.
    func screenTimeEvents(_ events: [ScreenTimeEventUpload]) async throws -> Set<String>
    /// Tells the server that this device no longer stays open for `window`, which a parent ended,
    /// or for any behind it.
    func confirmLocked(window: String) async throws
    /// Asks a parent for more time (a request queued on the lock screen). `requestId` is the
    /// Idempotency-Key, so a resent ask is made once.
    func askForTime(childId: String, requestId: String) async throws -> TimeRequestStatus
    /// Registers this install's APNs token for the device's child.
    func registerPushToken(_ request: PushTokenRequest) async throws
    /// Tells the server whether anything is locked here, for the parents. The old one doesn't ask.
    func reportLock(_ report: DeviceLockReport) async throws
}

extension OpenCozyAPI {
    func webSession() async throws -> DeviceWebSession { throw APIError.notConfigured }
    func screenTimeEvents(_ events: [ScreenTimeEventUpload]) async throws -> Set<String> { Set(events.map(\.id)) }
    func confirmLocked(window: String) async throws { throw APIError.notConfigured }
    func askForTime(childId: String, requestId: String) async throws -> TimeRequestStatus { TimeRequestStatus(id: requestId, state: .pending) }
    func registerPushToken(_ request: PushTokenRequest) async throws {}
    func reportLock(_ report: DeviceLockReport) async throws {}
}

/// The kid device client: every request is signed by the device key.
///
/// Paths are relative to `/api` (api/src/devices.yaml, screentime.yaml). Kid pushes come with
/// slice 11: until then `registerPushToken` is the protocol's no-op.
struct HTTPOpenCozyAPI: OpenCozyAPI {
    let baseURL: URL
    let signer: DeviceRequestSigner
    var session: URLSession = .shared

    private var http: APITransport { APITransport(baseURL: baseURL, auth: .device(signer), session: session) }

    func device() async throws -> DeviceInfo {
        let (data, receivedAt) = try await http.send("GET", "device")
        let info = try APITransport.decode(DeviceInfo.self, from: data)
        signer.clock.observe(serverTime: info.serverTime, receivedAt: receivedAt)
        return info
    }

    func screenTime(childId: String) async throws -> (ScreenTime, receivedAt: Date) {
        let (data, receivedAt) = try await http.send("GET", "children/\(childId)/screen-time")
        return (try APITransport.decode(ScreenTime.self, from: data), receivedAt)
    }

    func webSession() async throws -> DeviceWebSession {
        try await http.post("device/web-session", body: EmptyRequest(), as: DeviceWebSession.self)
    }

    func screenTimeEvents(_ events: [ScreenTimeEventUpload]) async throws -> Set<String> {
        // Each event is recorded once by its ID, so any key will do: a fresh one per send.
        Set(try await http.post("device/screen-time-events", body: ScreenTimeEventsRequest(events: events),
                                headers: ["Idempotency-Key": UUID().uuidString.lowercased()],
                                as: ScreenTimeEventsResponse.self).recorded)
    }

    func confirmLocked(window: String) async throws {
        // The same key each time, also after a restart, so sending it again is the same request. It names
        // this device: a child's other iPad confirms the same window, and the server takes a key from one only.
        _ = try await http.send("POST", "device/screen-time/locked", body: ScreenTimeLockedRequest(window: window),
                                headers: ["Idempotency-Key": "locked:\(signer.deviceId):\(window)"])
    }

    func askForTime(childId: String, requestId: String) async throws -> TimeRequestStatus {
        try await http.post("children/\(childId)/time-requests", body: EmptyRequest(),
                            headers: ["Idempotency-Key": requestId], as: TimeRequestStatus.self)
    }

    func registerPushToken(_ request: PushTokenRequest) async throws {
        _ = try await http.put("device/push", body: request, headers: ["Idempotency-Key": UUID().uuidString.lowercased()], as: PushTokenResponse.self)
    }

    func reportLock(_ report: DeviceLockReport) async throws {
        _ = try await http.send("PUT", "device/lock", body: report, headers: ["Idempotency-Key": UUID().uuidString.lowercased()])
    }
}

/// `PUT /api/device/lock` → 204.
struct DeviceLockReport: Encodable, Equatable, Sendable {
    enum State: String, Encodable, Sendable {
        case locked, open
        case noPermission = "no_permission"
        case needsApps = "needs_apps"
    }

    struct Late: Encodable, Equatable, Sendable {
        var overSecondsAgo: Int
        var lockedSecondsAgo: Int
    }

    var state: State
    /// How long it stays open by itself; only with `open`.
    var openSeconds: Int?
    var byParent: Bool?
    var late: Late?

    /// The most the server takes.
    private static let longest = 30 * 24 * 60 * 60

    init(_ lock: ScreenTimeLock, permitted: Bool, clock: ClockReading = .now()) {
        state = !permitted ? .noPermission : lock.needsApps ? .needsApps : .locked
        if state == .locked, let left = LockDecision.remaining(state: lock.store.unlockState, bonus: lock.store.oneMoreMinute,
                                                               parent: lock.store.openedByParent, clock: clock),
           // Or it opens any moment, perhaps when this app can't say so any more. The server wakes it at the end.
           lock.store.openUntil != nil || lock.waitsForMonitor(clock: clock) {
            state = .open
            openSeconds = min(max(1, Int(left.rounded(.up))), Self.longest)
            // Whoever's time ends last is why it is open that long.
            let own = lock.childsTime(clock: clock), parents = lock.openedByParent(clock: clock)
            if let parents, own.map({ $0 < parents }) ?? true { byParent = true }
        }
        late = lock.store.lateLock.map { late in
            let ago = { (date: Date) in min(max(0, Int(clock.wall.timeIntervalSince(date).rounded())), Self.longest) }
            return Late(overSecondsAgo: ago(late.over), lockedSecondsAgo: ago(late.locked))
        }
    }

    /// Whether the server knows this already, if `other` was sent `seconds` ago. Clocks and requests take a moment.
    func isOldNews(after other: DeviceLockReport, seconds: TimeInterval) -> Bool {
        guard late == nil, state == other.state, byParent == other.byParent else { return false }
        return abs(Double(openSeconds ?? 0) - (Double(other.openSeconds ?? 0) - (openSeconds == nil ? 0 : seconds))) < 5
    }
}

/// `POST /api/device/screen-time-events` → `{ recorded: [id] }`.
struct ScreenTimeEventUpload: Encodable, Equatable, Sendable {
    var id: String
    var kind: String
    var secondsAgo: Int

    init(_ event: ScreenTimeEvent, now: ClockReading) {
        id = event.id
        kind = event.kind.rawValue
        secondsAgo = min(event.secondsAgo(now: now), 7 * 24 * 60 * 60)
    }
}

struct ScreenTimeEventsRequest: Encodable, Sendable { var events: [ScreenTimeEventUpload] }
struct ScreenTimeEventsResponse: Decodable, Sendable { var recorded: [String] }

/// `POST /api/device/screen-time/locked` → 204.
struct ScreenTimeLockedRequest: Encodable, Sendable { var window: String }

/// `{}`: for POSTs whose meaning is all in the signed headers.
struct EmptyRequest: Encodable, Sendable {}

/// `POST /api/device/pair` (no auth): redeems a pairing token or code for a
/// device bound to this public key.
struct DevicePairRequest: Encodable, Equatable, Sendable {
    var token: String?
    var code: String?
    /// Standard padded base64 of the 65-byte X9.63 public key.
    var publicKey: String
    /// Proof of possession: base64url (no padding) raw r||s signature by the new key
    /// over `proofMessage`. Required by the server.
    var proof: String = ""
    /// `ios` (see `DevicePlatform`).
    var platform: String
    /// 1 to 80 characters.
    var name: String

    /// `OPENCOZY-PAIR-V1`, the token or code exactly as sent, and the public key
    /// exactly as sent: 3 lines, no trailing newline.
    static func proofMessage(secret: String, publicKey: String) -> String {
        ["OPENCOZY-PAIR-V1", secret, publicKey].joined(separator: "\n")
    }

    /// Signs the proof with the new key. Call after `token` or `code` is set.
    mutating func prove(with key: any DeviceSigningKey) throws {
        let message = Self.proofMessage(secret: token ?? code ?? "", publicKey: publicKey)
        proof = try key.signatureRaw(for: Data(message.utf8)).base64URL
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(token, forKey: .token)
        try c.encodeIfPresent(code, forKey: .code)
        try c.encode(publicKey, forKey: .publicKey)
        try c.encode(proof, forKey: .proof)
        try c.encode(platform, forKey: .platform)
        try c.encode(name, forKey: .name)
    }

    private enum CodingKeys: String, CodingKey { case token, code, publicKey, proof, platform, name }
}

/// What pairing gave: the device, when that was heard, and which of the two servers it was.
struct PairedDevice: Sendable {
    var info: DeviceInfo
    var receivedAt: Date
    var side: ServerSide
}

protocol DevicePairingAPI: Sendable {
    func pair(origin: URL, _ request: DevicePairRequest) async throws -> PairedDevice
}

struct HTTPDevicePairingAPI: DevicePairingAPI {
    var session: URLSession = .shared

    /// The pairing code doesn't say which server made it. The new one is asked first. The old one
    /// doesn't know that path and answers 404 without a code of OpenCozy's.
    func pair(origin: URL, _ request: DevicePairRequest) async throws -> PairedDevice {
        do {
            let (data, receivedAt) = try await APITransport(baseURL: origin, auth: .none, session: session).send("POST", "device/pair", body: request)
            return PairedDevice(info: try APITransport.decode(DeviceInfo.self, from: data), receivedAt: receivedAt, side: .new)
        } catch APIError.server(404, _, nil) {
            let (data, receivedAt) = try await APITransport(baseURL: origin, auth: .none, side: .old, session: session)
                .send("POST", "v1/devices/pair", body: OldDevicePairRequest(request))
            return PairedDevice(info: try APITransport.decode(OldDeviceInfo.self, from: data).info, receivedAt: receivedAt, side: .old)
        }
    }
}

/// Small JSON-over-HTTP helper for `/api`. Errors come back as `APIError`.
/// `path` is relative to `/api`.
struct APITransport: Sendable {
    enum Auth: Sendable {
        case none
        /// Parent session token (`ocp_…`).
        case bearer(String)
        /// A paired child's device: every request signed with its Secure Enclave key.
        case device(DeviceRequestSigner)
    }

    let baseURL: URL
    var auth: Auth
    /// Whose errors to expect.
    var side: ServerSide
    var session: URLSession = .shared

    init(baseURL: URL, auth: Auth, side: ServerSide = .new, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.auth = auth
        self.side = side
        self.session = session
    }

    init(baseURL: URL, token: String?, side: ServerSide = .new, session: URLSession = .shared) {
        self.init(baseURL: baseURL, auth: token.map(Auth.bearer) ?? .none, side: side, session: session)
    }

    func get<T: Decodable>(_ path: String, as type: T.Type) async throws -> T {
        try Self.decode(type, from: try await send("GET", path).0)
    }

    func post<B: Encodable, T: Decodable>(_ path: String, body: B, headers: [String: String] = [:], as type: T.Type) async throws -> T {
        try Self.decode(type, from: try await send("POST", path, body: body, headers: headers).0)
    }

    func put<B: Encodable, T: Decodable>(_ path: String, body: B, headers: [String: String] = [:], as type: T.Type) async throws -> T {
        try Self.decode(type, from: try await send("PUT", path, body: body, headers: headers).0)
    }

    func delete(_ path: String) async throws {
        _ = try await send("DELETE", path)
    }

    /// Returns the body and the local time the response arrived.
    func send(_ method: String, _ path: String, query: [URLQueryItem] = [], body: (any Encodable)? = nil,
              headers: [String: String] = [:]) async throws -> (Data, Date) {
        let req = try request(method, path, query: query, body: body, headers: headers)
        guard case .device(let signer) = auth else { return try await perform(req).checked() }
        let first = try await perform(signed(req, signer))
        // OpenCozy's 401 may only mean our clock is off. If the server's Date header
        // disagrees by more than 30 s, correct the offset and retry once with a
        // fresh nonce and timestamp.
        if first.status == 401, first.error?.isRefusal == true, let serverNow = first.serverDate,
           abs(serverNow.timeIntervalSince(signer.clock.now(local: first.receivedAt))) > 30 {
            signer.clock.observe(serverTime: serverNow, receivedAt: first.receivedAt)
            return try await perform(signed(req, signer)).checked()
        }
        return try first.checked()
    }

    /// Without a device's signature, which is made for each try.
    private func request(_ method: String, _ path: String, query: [URLQueryItem] = [], body: (any Encodable)? = nil,
                         headers: [String: String] = [:]) throws -> URLRequest {
        var url = baseURL.appending(path: "api/\(path)")
        if !query.isEmpty { url.append(queryItems: query) }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue(Self.clientHeader, forHTTPHeaderField: "X-OpenCozy-Client")
        for (name, value) in headers { req.setValue(value, forHTTPHeaderField: name) }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(body)
        }
        if case .bearer(let token) = auth { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return req
    }

    private func signed(_ request: URLRequest, _ signer: DeviceRequestSigner) throws -> URLRequest {
        var copy = request
        try signer.sign(&copy)
        return copy
    }

    /// The cookies an answer sets. Nothing in the app keeps or sends them by itself.
    func cookies(_ method: String, _ path: String, body: any Encodable) async throws -> [HTTPCookie] {
        let reply = try await perform(request(method, path, body: body))
        _ = try reply.checked()
        return reply.cookies
    }

    private struct Reply {
        var data: Data
        var status: Int
        var receivedAt: Date
        var serverDate: Date?
        var side: ServerSide
        var cookies: [HTTPCookie]

        /// Nil for a 2xx.
        var error: APIError? {
            guard !(200..<300).contains(status) else { return nil }
            return .server(status: status, message: ErrorBody.message(in: data) ?? HTTPURLResponse.localizedString(forStatusCode: status),
                           code: ErrorBody.code(in: data, status: status, side: side))
        }

        func checked() throws -> (Data, Date) {
            if let error { throw error }
            return (data, receivedAt)
        }
    }

    private func perform(_ req: URLRequest) async throws -> Reply {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.answer(to: req)
        } catch {
            throw APIError.transport(error.localizedDescription)
        }
        let receivedAt = Date()
        guard let http = response as? HTTPURLResponse else { throw APIError.transport("No HTTP response") }
        let serverDate = http.value(forHTTPHeaderField: "Date").flatMap(DeviceClock.parseHTTPDate)
        return Reply(data: data, status: http.statusCode, receivedAt: receivedAt, serverDate: serverDate, side: side, cookies: http.cookies)
    }

    static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try APIDates.decoder().decode(type, from: data)
        } catch {
            throw APIError.decoding(String(describing: error))
        }
    }

    /// `X-OpenCozy-Client: OpenCozy-iOS/<version>`; a server can answer 426 to an app too old for it.
    static let clientHeader = "OpenCozy-iOS/\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0")"

    /// `{ "error": { "code", "message" } }`; the old server's `{ "error": "…" }` too.
    enum ErrorBody {
        private struct Current: Decodable { struct Detail: Decodable { var code: String; var message: String }; var error: Detail }
        private struct Previous: Decodable { var error: String }

        static func message(in data: Data) -> String? {
            if let body = try? JSONDecoder().decode(Current.self, from: data) { return body.error.message }
            return (try? JSONDecoder().decode(Previous.self, from: data))?.error
        }

        /// Nil when the body isn't that server's error. The old server has no codes: its own error
        /// gets the code the new server gives for the same status.
        static func code(in data: Data, status: Int, side: ServerSide) -> String? {
            switch side {
            case .new: return (try? JSONDecoder().decode(Current.self, from: data))?.error.code
            case .old:
                guard (try? JSONDecoder().decode(Previous.self, from: data)) != nil else { return nil }
                return switch status {
                case 401: "unauthorized"
                case 403: "forbidden"
                default: "old_server"
                }
            }
        }
    }
}

enum BaseURL {
    /// Normalises a server origin: requires https and a host, drops any path, query
    /// or trailing slash. Plain http is accepted only for this machine (a local dev
    /// server on the simulator), so a pairing token or a sign-in never crosses
    /// the network in cleartext.
    static func parse(_ text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var components = URLComponents(string: trimmed),
              let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased(), !host.isEmpty,
              scheme == "https" || (scheme == "http" && loopbackHosts.contains(host)) else { return nil }
        components.scheme = scheme
        components.path = ""
        components.query = nil
        components.fragment = nil
        components.user = nil
        components.password = nil
        return components.url
    }

    static let loopbackHosts: Set<String> = ["localhost", "127.0.0.1", "::1", "[::1]"]
}

extension URLSession {
    /// The answer of the server that was asked. A redirect counts as the answer: following it would
    /// take the request, and a bearer token with it, wherever it points. Cookies are neither sent nor
    /// kept; only the web view has any.
    func answer(to request: URLRequest) async throws -> (Data, URLResponse) {
        var request = request
        request.httpShouldHandleCookies = false
        return try await data(for: request, delegate: NoRedirects())
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest) async -> URLRequest? { nil }
    }
}

private extension HTTPURLResponse {
    var cookies: [HTTPCookie] {
        guard let url, let headers = allHeaderFields as? [String: String] else { return [] }
        return HTTPCookie.cookies(withResponseHeaderFields: headers, for: url)
    }
}
