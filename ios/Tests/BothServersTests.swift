import CryptoKit
import Foundation
import Testing
@testable import OpenCozy

/// A child's device during the move: the old pairing keeps working as it did, and the new server
/// takes over only when it says that it has started.
@MainActor
struct BothServersTests {
    nonisolated static let deviceId = "0f3c2a1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b"
    nonisolated static let childId = "00000000-0000-4000-8000-0000000000c9"

    /// The old server while the child has `minutes` left.
    nonisolated static func old(minutes: Double?) -> StandInServer.Answers {
        { request in
            let now = Date()
            switch request.line {
            case "GET /api/v1/device":
                return .ok(#"{"device":{"id":"\#(deviceId)","name":"Robin's iPad","platform":"ios","childId":"\#(childId)","childName":"Robin","pairedAt":"2026-11-01T10:00:00.000Z","lastSeenAt":null,"revokedAt":null},"household":{"id":"h1","name":"The Example House"},"scopes":[],"serverTime":"\#(now.ISO8601Format())"}"#)
            case "GET /api/v1/screen-time?target=personal":
                let until = minutes.map { "\"\(now.addingTimeInterval($0 * 60).ISO8601Format())\"" } ?? "null"
                return .ok(#"{"serverTime":"\#(now.ISO8601Format())","children":[{"childId":"another","target":"personal","activeGrants":[],"unlockedUntil":"2099-01-01T00:00:00.000Z"},{"childId":"\#(childId)","target":"personal","activeGrants":[],"unlockedUntil":\#(until),"secondsRemaining":600,"allowedHours":null,"timeRequest":null}],"webFilter":{"gamePortals":[],"games":[]}}"#)
            case "POST /api/v1/device/time-requests": return .ok(#"{"request":{"id":"r1","state":"pending"}}"#)
            case "PUT /api/v1/device/push-token": return .ok("{}")
            default: return .page(404)
            }
        }
    }

    /// The new server: its answer to "have you started?", then `LockTests.answers`.
    nonisolated static func new(started: StandInServer.Answer?, minutes: Double? = nil) -> StandInServer.Answers {
        { $0.path == "/api/started" ? started : LockTests.answers(minutes: minutes)($0) }
    }

    nonisolated static func started(_ started: Bool) -> StandInServer.Answer { .ok(#"{"started":\#(started)}"#) }

    static func isolatedConfig() -> AppConfig {
        let unique = "org.opencozy.tests.\(UUID().uuidString)"
        return AppConfig(keys: DeviceKeyStore(keychain: Keychain(service: unique)), clock: DeviceClock(defaultsSuite: unique), defaultsSuite: unique)
    }

    /// An iPad paired with the given servers.
    private func iPad(old: StandInServer?, new: StandInServer?) throws -> AppModel {
        let config = Self.isolatedConfig()
        for (side, server, id) in [(ServerSide.old, old, Self.deviceId), (.new, new, StandInServer.deviceId)] {
            guard let server else { continue }
            let pairing = config.on(side)
            pairing.keys.save(try pairing.keys.generate().blob)
            pairing.deviceId = id
            pairing.baseURL = server.origin
        }
        return AppModel(preview: nil, config: config, session: StandInServer.session)
    }

    // MARK: The old pairing

    /// Written the way the installed app wrote it, so the update finds it.
    @Test func theInstalledAppsPairingIsFound() throws {
        let suite = "org.opencozy.tests.\(UUID().uuidString)", keychain = Keychain(service: suite)
        let defaults = try #require(UserDefaults(suiteName: suite))
        let blob = try DeviceKeyStore(keychain: keychain).generate().blob
        defaults.set("https://opencozy.example.test", forKey: "baseURL.v2")
        defaults.set(Self.deviceId, forKey: "deviceId.v1")
        defaults.set(12.0, forKey: "device.clockOffset.v1")
        keychain.set(blob, for: "device-key.v1")
        let config = AppConfig(keys: DeviceKeyStore(keychain: keychain), clock: DeviceClock(defaultsSuite: suite), defaultsSuite: suite)
        let model = AppModel(preview: nil, config: config)
        #expect(model.side == .old)
        #expect(model.config.isConfigured && model.config.deviceId == Self.deviceId && model.config.clock.offset == 12)
        #expect(model.otherConfig == nil)
    }

    @Test func theOldServerIsSpokenToAsBefore() async throws {
        let server = StandInServer(Self.old(minutes: 45))
        let model = try iPad(old: server, new: nil)
        await model.didReceivePushToken(Data([0xab]))
        model.lock.store.queuedTimeRequest = QueuedTimeRequest(requestId: "ask-1", at: Date())
        await model.refresh()
        let left = try #require(model.unlockedUntil).timeIntervalSinceNow
        #expect((44 * 60...45 * 60 + 1).contains(left))
        #expect(model.childName == "Robin")
        #expect(Set(server.requests.map(\.line)) == ["GET /api/v1/device", "GET /api/v1/screen-time?target=personal",
                                                     "POST /api/v1/device/time-requests", "PUT /api/v1/device/push-token"])
        #expect(server.requests.allSatisfy { $0.headers["X-OpenCozy-Device"] == Self.deviceId && $0.headers["X-OpenCozy-Signature"]?.count == 86 })
        #expect(server.requests.first { $0.method == "POST" }?.json as? [String: String] == ["requestId": "ask-1"])
    }

    @Test func theOldServersOwnRefusalLocksAndAnErrorPageDoesNot() async throws {
        let server = StandInServer(Self.old(minutes: 45))
        let model = try iPad(old: server, new: nil)
        await model.refresh()
        let until = model.unlockedUntil
        for page in [StandInServer.Answer.page(401), .page(403), .page(502), .init(status: 503, body: #"{"error":"Service unavailable."}"#)] {
            server.answer { _ in page }
            await model.refresh()
            #expect(until != nil && model.unlockedUntil == until)
        }
        server.answer { _ in .init(status: 401, body: #"{"error":"Unauthorized."}"#) }
        await model.refresh()
        #expect(model.unlockedUntil == nil && model.accessProblem != nil)
    }

    // MARK: Changing sides

    nonisolated static let notAnAnswer: [StandInServer.Answer?] = [
        nil, .page(200), .page(404), .page(503), .error(401, "unauthorized"), .ok("{}"), .ok(#"{"started":"true"}"#), .init(status: 500, body: #"{"started":true}"#)
    ]

    @Test(arguments: notAnAnswer)
    func anythingButItsOwnAnswerChangesNothing(answer: StandInServer.Answer?) async throws {
        let old = StandInServer(Self.old(minutes: 45)), new = StandInServer(Self.new(started: answer))
        let model = try iPad(old: old, new: new)
        await model.refresh()
        #expect(model.side == .old && model.unlockedUntil != nil && model.accessProblem == nil)
        // Nor does it send an iPad back that has moved.
        new.answer(Self.new(started: Self.started(true), minutes: 20))
        await model.refresh()
        new.answer(Self.new(started: answer, minutes: 20))
        await model.refresh()
        #expect(model.side == .new && model.unlockedUntil != nil)
    }

    @Test func theNewServerTakesOverWhenItHasStartedAndBack() async throws {
        let old = StandInServer(Self.old(minutes: 45)), new = StandInServer(Self.new(started: Self.started(false)))
        let model = try iPad(old: old, new: new)
        await model.refresh()
        #expect(model.side == .old && model.unlockedUntil != nil)
        #expect(new.requests.map(\.line) == ["GET /api/started"], "nothing else until it has started")

        new.answer(Self.new(started: Self.started(true)))
        await model.refresh()
        #expect(model.side == .new && model.config.baseURL == new.origin)
        #expect(model.unlockedUntil == nil, "the new server's word counts")
        let asked = old.requests.count
        await model.refresh()
        #expect(old.requests.count == asked)

        new.answer(Self.new(started: Self.started(false)))
        await model.refresh()
        #expect(model.side == .old && model.unlockedUntil != nil)
    }

    /// The change itself takes none of the child's time away: it runs on until the new server says otherwise.
    @Test func runningTimeSurvivesTheChange() async throws {
        let old = StandInServer(Self.old(minutes: 45)), new = StandInServer(Self.new(started: Self.started(false)))
        let model = try iPad(old: old, new: new)
        await model.refresh()
        let until = model.unlockedUntil
        OpenedByParent.start(store: model.lock.store, clock: .now())
        new.answer { $0.path == "/api/started" ? Self.started(true) : nil }
        await model.refresh()
        #expect(model.side == .new)
        #expect(until != nil && model.unlockedUntil == until)
        #expect(model.lock.openedByParent() == nil, "what a parent opened on the iPad isn't the child's time")
    }

    @Test func aChoiceByHandHoldsUntilTheServerSaysSomethingNew() async throws {
        let old = StandInServer(Self.old(minutes: nil)), new = StandInServer(Self.new(started: Self.started(true)))
        let model = try iPad(old: old, new: new)
        await model.refresh()
        #expect(model.side == .new)
        await model.follow(.old)
        await model.refresh()
        #expect(model.side == .old)
        new.answer(Self.new(started: Self.started(false)))
        await model.refresh()
        new.answer(Self.new(started: Self.started(true)))
        await model.refresh()
        #expect(model.side == .new)
    }

    // MARK: Pairing beside the old one

    @Test func pairingWithTheNewServerKeepsTheOldOne() async throws {
        let old = StandInServer(Self.old(minutes: 45))
        let new = StandInServer { request in
            request.path == "/api/device/pair" ? LockTests.answers(minutes: nil)(.init(method: "GET", path: "/api/device", headers: [:], body: Data()))
                : Self.new(started: Self.started(false))(request)
        }
        let model = try iPad(old: old, new: nil)
        await model.refresh()
        let key = model.config.keys.load()?.publicKeyX963
        let paired = try await model.pair(.code(origin: new.origin, code: "ABCD-EFGH"), deviceName: "Robin's iPad",
                                          pairing: HTTPDevicePairingAPI(session: StandInServer.session))
        #expect(paired.side == .new)
        #expect(model.side == .old && model.config.deviceId == Self.deviceId && model.config.keys.load()?.publicKeyX963 == key)
        #expect(model.otherConfig?.deviceId == StandInServer.deviceId && model.otherConfig?.isConfigured == true)
        #expect(model.unlockedUntil != nil)

        model.unpair()
        #expect(!model.config.isKnown && model.otherConfig == nil)
    }

    @Test func theOldServerIsPairedOnItsOwnPath() async throws {
        let server = StandInServer { $0.line == "POST /api/v1/devices/pair" ? Self.old(minutes: nil)(.init(method: "GET", path: "/api/v1/device", headers: [:], body: Data())) : .page(404) }
        let request = DevicePairRequest(token: "t", publicKey: "BA==", proof: "p", platform: "ios", name: "Robin's iPad")
        #expect(try await HTTPDevicePairingAPI(session: StandInServer.session).pair(origin: server.origin, request).side == .old)
        #expect(server.requests.last?.json as? [String: String] == ["token": "t", "publicKey": "BA==", "proof": "p", "platform": "ios", "deviceName": "Robin's iPad"])

        // A refused code isn't tried on the other path.
        let new = StandInServer { _ in .error(404, "not_found") }
        await #expect(throws: APIError.self) { try await HTTPDevicePairingAPI(session: StandInServer.session).pair(origin: new.origin, request) }
        #expect(new.requests.count == 1)
    }
}
