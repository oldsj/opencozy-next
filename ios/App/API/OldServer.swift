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
        _ = try await http.put("v1/device/push-token", body: request, as: PushTokenResponse.self)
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
