import Foundation

// The previous server's API, as the app installed before this one spoke it, translated to this
// app's own models. It is here only for the move: a device paired with the old server keeps working
// until the new one takes over, and after a way back. Delete this file when the old server retires.

/// The kid device's calls. Signed exactly like the new server's; only the paths and shapes differ.
struct OldOpenCozyAPI: OpenCozyAPI {
    let baseURL: URL
    let signer: DeviceRequestSigner
    var session: URLSession = .shared

    private var http: APITransport { APITransport(baseURL: baseURL, auth: .device(signer), side: .old, session: session) }

    func device() async throws -> DeviceInfo {
        let (data, receivedAt) = try await http.send("GET", "v1/device")
        let info = try APITransport.decode(OldDeviceInfo.self, from: data).info
        signer.clock.observe(serverTime: info.serverTime, receivedAt: receivedAt)
        return info
    }

    func screenTime(childId: String) async throws -> (ScreenTime, receivedAt: Date) {
        let (data, receivedAt) = try await http.send("GET", "v1/screen-time", query: [URLQueryItem(name: "target", value: "personal")])
        return (try APITransport.decode(OldScreenTime.self, from: data).screenTime(childId: childId), receivedAt)
    }

    func webSession() async throws -> DeviceWebSession {
        try await http.post("v1/device/web-session", body: EmptyRequest(), as: DeviceWebSession.self)
    }

    func screenTimeEvents(_ events: [ScreenTimeEventUpload]) async throws -> Set<String> {
        Set(try await http.post("v1/device/screen-time-events", body: ScreenTimeEventsRequest(events: events), as: ScreenTimeEventsResponse.self).recorded)
    }

    func askForTime(childId: String, requestId: String) async throws -> TimeRequestStatus {
        struct Ask: Encodable { var requestId: String }
        struct Reply: Decodable { var request: TimeRequestStatus }
        return try await http.post("v1/device/time-requests", body: Ask(requestId: requestId), as: Reply.self).request
    }

    func registerPushToken(_ request: PushTokenRequest) async throws {
        _ = try await http.put("v1/device/push-token", body: request.forOldServer, as: PushTokenResponse.self)
    }
}

/// `GET /api/v1/device`, and the answer to pairing.
struct OldDeviceInfo: Decodable, Sendable {
    struct Device: Decodable, Sendable {
        var id: String
        var name: String
        var platform: String
        var childId: String?
        var childName: String?
        var pairedAt: Date
        var lastSeenAt: Date?
    }

    struct Household: Decodable, Sendable {
        var id: String
        var name: String
        var lockMessage: String?
    }

    var device: Device
    var household: Household
    var serverTime: Date

    var info: DeviceInfo {
        DeviceInfo(device: DeviceRecord(id: device.id, name: device.name, platform: device.platform,
                                        child: device.childId.map { DeviceChild(id: $0, name: device.childName ?? "") },
                                        pairedAt: device.pairedAt, lastSeenAt: device.lastSeenAt),
                   // It doesn't send its time zone. Nothing here reads it.
                   household: DeviceHousehold(id: household.id, name: household.name, timeZone: TimeZone.current.identifier,
                                              lockMessage: household.lockMessage ?? ShieldText.defaultMessage),
                   serverTime: serverTime)
    }
}

/// `GET /api/v1/screen-time?target=personal`: one entry per child the caller may see.
struct OldScreenTime: Decodable, Sendable {
    struct Grant: Decodable, Sendable {
        var redemptionId: String
        var startsAt: Date
        var endsAt: Date
    }

    struct Child: Decodable, Sendable {
        var childId: String
        var target: String
        var activeGrants: [Grant]
        var unlockedUntil: Date?
        var secondsRemaining: Int?
        var allowedHours: HoursNow?
        var timeRequest: TimeRequestStatus?
    }

    var serverTime: Date
    var children: [Child]
    var webFilter: WebFilterLists?

    /// A child without an entry is locked.
    func screenTime(childId: String) -> ScreenTime {
        let child = children.first { $0.childId == childId && $0.target == "personal" }
        return ScreenTime(serverTime: serverTime, childId: childId, bankedSeconds: child?.secondsRemaining ?? 0,
                          unlockedUntil: child?.unlockedUntil,
                          windows: child?.activeGrants.map { ScreenTimeWindow(id: $0.redemptionId, startsAt: $0.startsAt, endsAt: $0.endsAt) } ?? [],
                          hoursNow: child?.allowedHours, timeRequest: child?.timeRequest, webFilter: webFilter)
    }
}

/// `POST /api/v1/devices/pair`: the same key and proof, with the name in another field.
struct OldDevicePairRequest: Encodable, Sendable {
    var token: String?
    var code: String?
    var publicKey: String
    var proof: String
    var platform: String
    var deviceName: String

    init(_ request: DevicePairRequest) {
        (token, code, publicKey, proof) = (request.token, request.code, request.publicKey, request.proof)
        (platform, deviceName) = (request.platform, request.name)
    }
}

// MARK: A parent's phone

/// A parent phone's calls, with the `ocp_` session it got from the web view's sign-in.
struct OldParentAPI: ParentAPI {
    let baseURL: URL
    let token: String?
    var session: URLSession = .shared

    private var http: APITransport { APITransport(baseURL: baseURL, token: token, side: .old, session: session) }

    /// Signing in happens in the web view, and `ParentModel.enableFromWebSession` follows.
    func signIn(_ request: PhoneSignInRequest) async throws -> SignInResponse { throw APIError.notConfigured }
    func webSession() async throws -> [HTTPCookie] { throw APIError.notConfigured }

    func session() async throws -> SessionResponse {
        let old = try await http.get("v1/parent/session", as: OldPhoneSession.self)
        return SessionResponse(session: old.session.info, me: ParentMe(household: old.household))
    }

    func signOut() async throws { try await http.delete("v1/parent/session") }

    func inbox() async throws -> InboxResponse {
        try await http.get("v1/parent/approvals", as: OldInbox.self).inbox
    }

    func approve(id: String, version: Int?, idempotencyKey: String) async throws -> Decision {
        _ = try await http.post("v1/parent/approvals/\(InboxPath.id(id))/approve", body: OldDecision(key: idempotencyKey, version: version), as: Ignored.self)
        return Decision(id: id, state: .approved)
    }

    func reject(id: String, version: Int?, _ request: RejectRequest, idempotencyKey: String) async throws -> Decision {
        _ = try await http.post("v1/parent/approvals/\(InboxPath.id(id))/reject",
                                body: OldDecision(key: idempotencyKey, version: version, reason: request.sentReason), as: Ignored.self)
        return Decision(id: id, state: .rejected)
    }

    func answer(id: String, version: Int?, _ request: TimeAnswerRequest, idempotencyKey: String) async throws -> Decision {
        _ = try await http.post("v1/parent/time-requests/\(InboxPath.id(id))/answer",
                                body: OldDecision(key: idempotencyKey, version: version, choice: request.choice), as: Ignored.self)
        return Decision(id: id, state: request.choice == "no" ? .rejected : .approved)
    }

    /// This app shows none of its TV notifications.
    func answerTV(question: String, _ request: TVAnswerRequest, idempotencyKey: String) async throws { throw APIError.notConfigured }

    func registerPushToken(_ request: PushTokenRequest) async throws {
        _ = try await http.put("v1/parent/push-token", body: request.forOldServer, as: PushTokenResponse.self)
    }

    func unregisterPushToken() async throws { try await http.delete("v1/parent/push-token") }

    private struct Ignored: Decodable {}
}

/// The body of every decision. The request ID makes a retry count once.
private struct OldDecision: Encodable {
    var requestId: String
    var expectedVersion: Int
    var reason: String?
    var choice: String?

    init(key: String, version: Int?, reason: String? = nil, choice: String? = nil) throws {
        guard let version else { throw APIError.decoding("version") }
        (requestId, expectedVersion, self.reason, self.choice) = (key, version, reason, choice)
    }
}

/// `GET /api/v1/parent/session`, and with `token` the answer to `POST /api/parent-sessions`.
struct OldPhoneSession: Decodable, Sendable {
    struct Session: Decodable, Sendable {
        var id: String
        var deviceName: String
        var createdAt: Date
        var expiresAt: Date
        var lastUsedAt: Date?

        var info: ParentSessionInfo {
            ParentSessionInfo(id: id, name: deviceName, createdAt: createdAt, expiresAt: expiresAt, lastUsedAt: lastUsedAt)
        }
    }

    var token: String?
    var session: Session
    var household: HouseholdInfo
}

/// `GET /api/v1/parent/approvals`.
struct OldInbox: Decodable, Sendable {
    struct Approval: Decodable, Sendable {
        var id: String
        var state: String
        var kind: String
        var childId: String
        var childName: String
        var title: String
        var points: Int
        var requestedAt: Date
    }

    struct TimeRequest: Decodable, Sendable {
        var id: String
        var state: String
        var childId: String
        var childName: String
        var requestedAt: Date
    }

    var approvals: [Approval]
    var timeRequests: [TimeRequest]?
    var pendingCount: Int

    var inbox: InboxResponse {
        let chores = approvals.filter { $0.state == "pending" }.map {
            InboxItem(id: $0.id, kind: $0.kind == "routine" ? .routine : .completion, child: .init(id: $0.childId, name: $0.childName),
                      title: $0.title, points: $0.points, submittedAt: $0.requestedAt)
        }
        let time = (timeRequests ?? []).filter { $0.state == "pending" }.map {
            InboxItem(id: $0.id, kind: .timeRequest, child: .init(id: $0.childId, name: $0.childName), title: "More iPad time", submittedAt: $0.requestedAt)
        }
        return InboxResponse(items: chores + time, pendingCount: pendingCount)
    }
}

extension ApprovalPush {
    /// `approval.pending` and `approval.resolved` with an `approvalId`, `time.pending` and
    /// `time.resolved` with a `requestId`. Nil for the new server's payloads.
    init?(old body: [String: Any]) {
        func number(_ key: String) -> Int? { (body[key] as? NSNumber)?.intValue }
        let id: Any?
        switch body["type"] as? String {
        case "approval.pending":
            (id, event, kind, version) = (body["approvalId"], .pending, nil, number("approvalVersion"))
        case "approval.resolved":
            (id, event, kind, version) = (body["approvalId"], .resolved, nil, nil)
        case "time.pending":
            (id, event, kind, version) = (body["requestId"], .pending, "time_request", number("requestVersion"))
        case "time.resolved":
            (id, event, kind, version) = (body["requestId"], .resolved, "time_request", nil)
        default: return nil
        }
        guard let id = id as? String, !id.isEmpty, event == .resolved || version != nil else { return nil }
        approvalId = id
        pendingCount = number("pendingCount")
        side = .old
    }
}

/// When the parent web view should try `POST /api/parent-sessions`: on the first
/// page that isn't the sign-in page (the cookie may survive from last time), and
/// each time the page leaves `/login` (the web sign-in just finished). Not on
/// every navigation, so a signed-out web view doesn't call it repeatedly.
struct WebSignInWatcher {
    let origin: URL
    private var sawPage = false
    private var onLogin = false

    init(origin: URL) { self.origin = origin }

    mutating func shouldTry(after url: URL?) -> Bool {
        guard let url, WebPolicy.isSameOrigin(url, origin) else { return false }
        let path = url.path(percentEncoded: false)
        let isLogin = path == "/login" || path.hasPrefix("/login/")
        defer { onLogin = isLogin; if !isLogin { sawPage = true } }
        if isLogin { return false }
        return !sawPage || onLogin
    }
}

/// Cookies from the web view's store, for the one native call that uses the web
/// sign-in (`POST /api/parent-sessions`).
enum WebCookies {
    /// The kid device's web-session cookie (`internal/actor` DeviceWebCookie).
    static let deviceCookieNames: Set<String> = ["__Host-device", "opencozy-device", "__Host-opencozy-device"]

    /// The cookies a browser would send to `url`.
    static func matching(_ cookies: [HTTPCookie], url: URL, now: Date = Date()) -> [HTTPCookie] {
        guard let host = url.host()?.lowercased() else { return [] }
        let path = url.path(percentEncoded: true).isEmpty ? "/" : url.path(percentEncoded: true)
        let https = url.scheme?.lowercased() == "https"
        return cookies.filter { cookie in
            let domain = cookie.domain.lowercased()
            let domainMatches = domain.hasPrefix(".")
                ? host == String(domain.dropFirst()) || host.hasSuffix(domain)
                : host == domain
            let cookiePath = cookie.path.isEmpty ? "/" : cookie.path
            let pathMatches = path == cookiePath || path.hasPrefix(cookiePath.hasSuffix("/") ? cookiePath : cookiePath + "/")
            return domainMatches && pathMatches && (!cookie.isSecure || https) && (cookie.expiresDate.map { $0 > now } ?? true)
        }
    }

    /// The `Cookie` header for minting a parent phone session, or nil when there's
    /// nothing to send or a device web-session cookie is present (never mint a
    /// parent credential from a jar a kid session has touched).
    static func parentHeader(_ cookies: [HTTPCookie], url: URL, now: Date = Date()) -> String? {
        let sent = matching(cookies, url: url, now: now)
        guard !sent.isEmpty, !sent.contains(where: { deviceCookieNames.contains($0.name) }) else { return nil }
        return HTTPCookie.requestHeaderFields(with: sent)["Cookie"]
    }
}

/// `POST /api/parent-sessions`: this phone's `ocp_` notification session from the
/// adult web sign-in. Sent natively (not from page JavaScript) with the web
/// view's cookie and the canonical `Origin`, so the token never enters the page.
enum ParentSessionMint {
    static func request(origin: URL, cookie: String, deviceName: String) throws -> URLRequest {
        var request = URLRequest(url: origin.appending(path: "api/parent-sessions"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue(cookie, forHTTPHeaderField: "Cookie")
        request.setValue(originHeader(origin), forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = try JSONEncoder().encode(["deviceName": deviceName])
        return request
    }

    /// `scheme://host[:port]`, as a browser sends it (default ports left out).
    static func originHeader(_ origin: URL) -> String {
        let scheme = origin.scheme?.lowercased() ?? "https"
        let host = origin.host()?.lowercased() ?? ""
        let defaultPort = scheme == "https" ? 443 : 80
        if let port = origin.port, port != defaultPort { return "\(scheme)://\(host):\(port)" }
        return "\(scheme)://\(host)"
    }

    static func send(_ request: URLRequest, session: URLSession = .shared) async throws -> (status: Int, body: Data) {
        let (data, response) = try await session.answer(to: request)
        guard let http = response as? HTTPURLResponse else { throw APIError.transport("No HTTP response") }
        return (http.statusCode, data)
    }
}
