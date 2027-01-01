import Foundation

// Parent device API (api/src/phones.yaml, inbox.yaml). The phone signs in through `/signin`
// (`PhoneSignIn`) and gets an `ocp_` phone session that acts as its adult: the inbox, decisions, its
// APNs token and the web view's own session.

/// An inbox id as a path segment: ids are UUIDs, anything else is refused rather
/// than put in a URL.
enum InboxPath {
    static func id(_ id: String) -> String {
        UUID(uuidString: id) != nil ? id.lowercased() : "invalid"
    }
}

/// `PhoneSession`: this phone's session as Manage lists it.
struct ParentSessionInfo: Decodable, Equatable, Sendable {
    var id: String
    /// What the phone is called in Manage.
    var name: String
    var createdAt: Date
    var expiresAt: Date
    var lastUsedAt: Date?
}

struct HouseholdInfo: Decodable, Equatable, Sendable {
    var id: String
    var name: String
}

/// `Me`, as far as the app shows it.
struct ParentMe: Decodable, Equatable, Sendable {
    var household: HouseholdInfo
}

/// `POST /api/phone/sessions`.
struct PhoneSignInRequest: Encodable, Equatable, Sendable {
    var code: String
    var verifier: String
    var deviceName: String
}

/// `PhoneSignedIn`.
struct SignInResponse: Decodable, Sendable {
    var token: String
    var session: ParentSessionInfo
    var me: ParentMe
}

/// `PhoneSelf`: `GET /api/phone/session`.
struct SessionResponse: Decodable, Sendable {
    var session: ParentSessionInfo
    var me: ParentMe
}

/// One thing waiting for an adult (api/src/inbox.yaml `InboxItem`). The native app
/// only needs the ids and the count, to keep notifications and the badge in step; the
/// inbox itself is the web app's.
struct InboxItem: Decodable, Equatable, Identifiable, Sendable {
    enum Kind: String, Decodable, Sendable {
        case completion, routine, redemption, timeRequest = "time_request", unknown
        init(from decoder: Decoder) throws {
            self = Kind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
        }
    }

    struct Child: Decodable, Equatable, Sendable {
        var id: String
        var name: String
    }

    var id: String
    var kind: Kind
    var child: Child
    var title: String
    var points: Int?
    var submittedAt: Date
    var minutesRequested: Int?
}

/// `GET /api/inbox` → `{ items, tvs }`, items oldest first; every item is pending.
struct InboxResponse: Decodable, Sendable {
    /// A TV that asks who's watching. Its notification has the question's id.
    struct TV: Decodable, Sendable {
        struct Prompt: Decodable, Sendable { var id: String }
        var prompt: Prompt?
    }

    struct TVList: Decodable, Sendable { var tvs: [TV] }

    var items: [InboxItem]
    var tvs: TVList?
    /// The old server also counts what the app doesn't list.
    var pendingCount: Int?
}

/// `POST /api/inbox/{id}/reject` `{ reason? }`. An empty reason is omitted (the server refuses one).
struct RejectRequest: Encodable, Equatable, Sendable {
    var reason: String?

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(sentReason, forKey: .reason)
    }

    /// The reason as sent: nil when empty or only whitespace.
    var sentReason: String? {
        reason.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
    }

    private enum CodingKeys: String, CodingKey { case reason }
}

/// `{ id, state }` after a decision.
struct Decision: Decodable, Equatable, Sendable {
    enum State: String, Decodable, Sendable { case approved, rejected }
    var id: String
    var state: State
}

enum PushEnvironment: String, Encodable, Sendable {
    case development, production

    /// The APNs environment this install's token belongs to, from the
    /// `aps-environment` entitlement in the embedded provisioning profile. App Store
    /// and TestFlight installs have no embedded profile and are always production.
    static let current: PushEnvironment = from(provisioningProfile: Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision")
        .flatMap { try? Data(contentsOf: $0) })

    /// `nil` (no profile) is production. A profile without a readable
    /// `aps-environment` is assumed to be development: Xcode and ad-hoc profiles.
    static func from(provisioningProfile data: Data?) -> PushEnvironment {
        guard let data else { return .production }
        guard let entitlements = ProvisioningProfile.entitlements(in: data),
              let value = entitlements["aps-environment"] as? String else { return .development }
        return value == "production" ? .production : .development
    }
}

/// Reads the property list inside a CMS-signed `embedded.mobileprovision` without
/// verifying the signature (the system already did, at install).
enum ProvisioningProfile {
    static func entitlements(in data: Data) -> [String: Any]? { plist(in: data)?["Entitlements"] as? [String: Any] }

    static func plist(in data: Data) -> [String: Any]? {
        guard let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex) else { return nil }
        let plist = data.subdata(in: start.lowerBound..<end.upperBound)
        return try? PropertyListSerialization.propertyList(from: plist, format: nil) as? [String: Any]
    }
}

/// `PUT /api/phone/session/push` (and the kid's `PUT /api/device/push`).
struct PushTokenRequest: Encodable, Equatable, Sendable {
    var token: String
    var environment: PushEnvironment
    /// When this install stops opening (`AppEnd`). Only the new server knows it, see `forOldServer`.
    var appEndsAt: String?

    var forOldServer: PushTokenRequest { PushTokenRequest(token: token, environment: environment) }
}

struct PushTokenResponse: Decodable {}

protocol ParentAPI: Sendable {
    func signIn(_ request: PhoneSignInRequest) async throws -> SignInResponse
    func session() async throws -> SessionResponse
    func signOut() async throws
    /// The cookie that signs the web view in.
    func webSession() async throws -> [HTTPCookie]
    func inbox() async throws -> InboxResponse
    /// `idempotencyKey` makes a retry replay the first answer instead of deciding twice. `version` is
    /// the one the notification had; only the old server wants it.
    func approve(id: String, version: Int?, idempotencyKey: String) async throws -> Decision
    func reject(id: String, version: Int?, _ request: RejectRequest, idempotencyKey: String) async throws -> Decision
    /// Answers a child's "Ask for more time" (an inbox item of kind `time_request`).
    func answer(id: String, version: Int?, _ request: TimeAnswerRequest, idempotencyKey: String) async throws -> Decision
    /// Answers a TV that asks who is watching.
    func answerTV(question: String, _ request: TVAnswerRequest, idempotencyKey: String) async throws
    func registerPushToken(_ request: PushTokenRequest) async throws
    func unregisterPushToken() async throws
}

/// `POST /api/inbox/{id}/answer` `{ choice }`: `30min`, `1h`, `all_day` or `no`.
struct TimeAnswerRequest: Encodable, Equatable, Sendable {
    var choice: String
}

/// `POST /api/tv-prompts/{id}/answer` `{ expectedVersion, answer, childId? }`.
struct TVAnswerRequest: Encodable, Equatable, Sendable {
    var expectedVersion: Int
    var answer: String
    var childId: String?

    init(_ answer: TVAnswer, version: Int) {
        expectedVersion = version
        switch answer {
        case .parents: self.answer = "parents"
        case .child(let id): (self.answer, childId) = ("child", id)
        case .notNow: self.answer = "not_now"
        }
    }
}

struct HTTPParentAPI: ParentAPI {
    let baseURL: URL
    let token: String?
    var session: URLSession = .shared

    private var http: APITransport { APITransport(baseURL: baseURL, token: token, session: session) }

    func signIn(_ request: PhoneSignInRequest) async throws -> SignInResponse {
        try await APITransport(baseURL: baseURL, token: nil, session: session)
            .post("phone/sessions", body: request, as: SignInResponse.self)
    }

    func session() async throws -> SessionResponse {
        try await http.get("phone/session", as: SessionResponse.self)
    }

    func signOut() async throws {
        try await http.delete("phone/session")
    }

    func webSession() async throws -> [HTTPCookie] {
        let cookies = try await http.cookies("POST", "phone/web-session", body: EmptyRequest()).filter { $0.name == "__Host-session" }
        guard !cookies.isEmpty else { throw APIError.decoding("no web session") }
        return cookies
    }

    func inbox() async throws -> InboxResponse {
        try await http.get("inbox", as: InboxResponse.self)
    }

    func approve(id: String, version: Int?, idempotencyKey: String) async throws -> Decision {
        try await http.post("inbox/\(InboxPath.id(id))/approve", body: EmptyRequest(), headers: ["Idempotency-Key": idempotencyKey], as: Decision.self)
    }

    func reject(id: String, version: Int?, _ request: RejectRequest, idempotencyKey: String) async throws -> Decision {
        try await http.post("inbox/\(InboxPath.id(id))/reject", body: request, headers: ["Idempotency-Key": idempotencyKey], as: Decision.self)
    }

    func answer(id: String, version: Int?, _ request: TimeAnswerRequest, idempotencyKey: String) async throws -> Decision {
        try await http.post("inbox/\(InboxPath.id(id))/answer", body: request, headers: ["Idempotency-Key": idempotencyKey], as: Decision.self)
    }

    func answerTV(question: String, _ request: TVAnswerRequest, idempotencyKey: String) async throws {
        _ = try await http.send("POST", "tv-prompts/\(InboxPath.id(question))/answer", body: request, headers: ["Idempotency-Key": idempotencyKey])
    }

    /// Commands need an Idempotency-Key; registering the same token again is harmless, so each
    /// call gets a fresh one.
    func registerPushToken(_ request: PushTokenRequest) async throws {
        _ = try await http.put("phone/session/push", body: request, headers: ["Idempotency-Key": UUID().uuidString.lowercased()], as: PushTokenResponse.self)
    }

    func unregisterPushToken() async throws {
        _ = try await http.send("DELETE", "phone/session/push", headers: ["Idempotency-Key": UUID().uuidString.lowercased()])
    }
}
