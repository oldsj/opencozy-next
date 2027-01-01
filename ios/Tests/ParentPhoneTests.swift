import CryptoKit
import Foundation
import Testing
@testable import OpenCozy

struct PhoneSignInTests {
    let origin = URL(string: "https://opencozy.example.org")!

    /// RFC 7636, appendix B.
    @Test func onlyTheHashLeavesTheApp() throws {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        let attempt = PhoneSignIn(random: try #require(Data(base64URL: verifier)))
        #expect(attempt.verifier == verifier)
        #expect(attempt.page(at: origin).absoluteString
                == "https://opencozy.example.org/signin?for=app&challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        #expect(PhoneSignIn().verifier.count == 43 && PhoneSignIn().verifier != PhoneSignIn().verifier)
    }

    @Test func theCodeComesFromItsOwnAddressOnly() throws {
        let code = String(repeating: "c", count: 43)
        #expect(try PhoneSignIn.code(in: URL(string: "opencozy://signin?code=\(code)")!) == code)
        for wrong in ["opencozy://signin", "opencozy://signin?code=short", "opencozy://other?code=\(code)", "https://signin?code=\(code)",
                      "opencozy://signin?error=sign_in_failed"] {
            #expect(throws: PhoneSignIn.Failure.refused("sign_in_failed")) { try PhoneSignIn.code(in: URL(string: wrong)!) }
        }
        #expect(throws: PhoneSignIn.Failure.refused("no_adult")) { try PhoneSignIn.code(in: URL(string: "opencozy://signin?error=no_adult")!) }
    }
}

/// A parent's phone during the move, with the app's own clients and a stand-in for each server.
@MainActor
struct ParentPhoneTests {
    nonisolated static let item = "0b9e2f4a-6c1d-4e8b-9a37-5f2d8c1e6b40"
    nonisolated static let code = String(repeating: "c", count: 43)
    nonisolated static func phone(_ name: String) -> String {
        #""id":"\#(name)","createdAt":"2026-11-07T10:00:00.000Z","expiresAt":"2027-02-05T10:00:00.000Z","lastUsedAt":null"#
    }

    nonisolated static func old(_ request: StandInServer.Request) -> StandInServer.Answer? {
        switch request.line {
        case "GET /api/v1/parent/session":
            .ok(#"{"session":{\#(phone("old-session")),"deviceName":"Example phone"},"household":{"id":"h","name":"The Example House"}}"#)
        case "GET /api/v1/parent/approvals":
            .ok(#"""
            {"approvals":[{"id":"\#(item)","version":3,"state":"pending","kind":"chore","childId":"k","childName":"Robin","title":"Tidy room","points":5,
                           "localDay":"2026-11-07","requestedAt":"2026-11-07T10:00:00.000Z","decidedAt":null,"reason":null}],
             "timeRequests":[{"id":"t1","version":1,"state":"pending","childId":"k","childName":"Robin","requestedAt":"2026-11-07T10:05:00.000Z"}],
             "tvPrompts":[{}],"pendingCount":3}
            """#)
        case "PUT /api/v1/parent/push-token", "POST /api/v1/parent/approvals/\(item)/approve", "POST /api/v1/parent/approvals/\(item)/reject",
             "POST /api/v1/parent/time-requests/\(item)/answer": .ok("{}")
        case "DELETE /api/v1/parent/session": .noContent
        default: .page(404)
        }
    }

    /// Every sign-in gives a new token: `ocp_1`, `ocp_2`…
    nonisolated static func new(started: StandInServer.Answer?) -> StandInServer.Answers {
        let signIns = Counter()
        return { request in
            switch request.line {
            case "GET /api/started": return request.headers["Authorization"] == nil ? .error(401, "unauthorized") : started
            case "POST /api/phone/sessions":
                let n = signIns.next()
                return .init(status: 201, body: #"{"token":"ocp_\#(n)","session":{\#(phone("new-session-\(n)")),"name":"Example phone"},"me":{"household":{"id":"h","name":"The Example House"}}}"#)
            case "GET /api/inbox": return .ok(#"{"items":[]}"#)
            case "PUT /api/phone/session/push": return .ok("{}")
            case "POST /api/phone/web-session":
                return .init(status: 204, body: "", headers: ["Set-Cookie": "__Host-session=example; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600"])
            case "DELETE /api/phone/session": return .noContent
            default: return .page(404)
            }
        }
    }

    final class Counter: @unchecked Sendable {
        private let lock = NSLock()
        private var count = 0
        func next() -> Int { lock.withLock { count += 1; return count } }
    }

    private let sheet: PhoneSignIn.Sheet = { _ in URL(string: "opencozy://signin?code=\(code)")! }

    private func phone(old: StandInServer?, log: NotificationLog? = nil) -> ParentModel {
        let unique = "org.opencozy.tests.\(UUID().uuidString)"
        let store = ParentStore(keychain: Keychain(service: unique), defaultsSuite: unique)
        if let old {
            // As the installed app wrote it.
            UserDefaults(suiteName: unique)?.set(old.origin.absoluteString, forKey: "parent.baseURL.v1")
            store.keychain.set("ocp_old", for: "parent-session.v1")
        }
        return ParentModel(store: store, session: StandInServer.session, notifier: log?.notifier ?? .none,
                           webData: WebDataGate(defaults: UserDefaults(suiteName: unique)!, clear: {}))
    }

    private func push(_ body: [String: Any]) throws -> ApprovalPush { try #require(ApprovalPush(userInfo: ["opencozy": body])) }

    // MARK: The old server

    @Test func theInstalledAppsSessionGoesOnAsBefore() async throws {
        let server = StandInServer(Self.old)
        let model = phone(old: server)
        #expect(model.side == .old && model.isSignedIn && model.origin == server.origin && model.otherSide == nil)
        await model.didReceivePushToken(Data([0xab]))
        await model.refresh()
        #expect(model.approvals.map(\.id) == [Self.item, "t1"] && model.pendingCount == 3 && model.household?.name == "The Example House")
        #expect(try await model.handleAction(.approve, push: push(["type": "approval.pending", "approvalId": Self.item, "approvalVersion": 3]), shown: .now) == .done)
        #expect(try await model.handleTimeAction(.oneHour, push: push(["type": "time.pending", "requestId": Self.item, "requestVersion": 2]), shown: .now) == .done)

        #expect(server.requests.allSatisfy { $0.headers["Authorization"] == "Bearer ocp_old" })
        #expect(server.requests.first?.line == "PUT /api/v1/parent/push-token")
        let approve = try #require(server.requests.first { $0.path.hasSuffix("/approve") }?.json)
        #expect(approve.keys.sorted() == ["expectedVersion", "requestId"] && approve["expectedVersion"] as? Int == 3)
        #expect(UUID(uuidString: approve["requestId"] as? String ?? "") != nil)
        let answer = try #require(server.requests.first { $0.path.hasSuffix("/answer") }?.json)
        #expect(answer["choice"] as? String == "1h" && answer["expectedVersion"] as? Int == 2)
    }

    /// An adult revoked this phone in Manage → Devices. The web view still holds the adult cookie, but
    /// the app must not quietly mint a new session, even after a relaunch, until it's turned on here.
    @Test func aRevokedPhoneStaysOff() async {
        let server = StandInServer(Self.old)
        let model = phone(old: server)
        server.answer { _ in .page(401) }
        await model.refresh()
        #expect(model.isSignedIn, "someone else's page says nothing about this phone")
        server.answer { _ in .init(status: 401, body: #"{"error":"Unauthorized."}"#) }
        await model.refresh()
        #expect(!model.isSignedIn)
        let relaunched = ParentModel(store: model.stores, session: StandInServer.session, notifier: .none)
        var minted = false
        #expect(await relaunched.enableFromWebSession(deviceName: "Phone") { _ in minted = true; return (201, Data()) } == .skipped)
        #expect(!minted && !relaunched.isSignedIn)
    }

    // MARK: Signing in to the new server

    @Test func anAddressSaysWhichServerItIs() async {
        let old = StandInServer(Self.old), new = StandInServer(Self.new(started: Self.started(true)))
        let onOld = phone(old: nil)
        #expect(await onOld.connect(old.origin.absoluteString) { _ in Issue.record("no sheet for the old one"); throw PhoneSignIn.Failure.cancelled })
        #expect(onOld.side == .old && onOld.origin == old.origin && !onOld.isSignedIn)

        let onNew = phone(old: nil)
        #expect(await onNew.connect(new.origin.absoluteString, sheet: sheet))
        #expect(onNew.side == .new && onNew.origin == new.origin && onNew.isSignedIn)

        // Nothing is kept of a sign-in that didn't happen.
        for failure in [PhoneSignIn.Failure.cancelled, .refused("no_adult")] {
            let neither = phone(old: nil)
            #expect(await !neither.connect(new.origin.absoluteString) { _ in throw failure })
            #expect(neither.origin == nil && !neither.isSignedIn && neither.errorMessage == failure.message)
        }
        let http = phone(old: nil)
        #expect(await !http.connect("http://192.0.2.10:3000", sheet: sheet))
        #expect(http.errorMessage == ParentModel.addressHint)
    }

    @Test func theCodeIsSwappedWithTheTextBehindTheHash() async throws {
        let server = StandInServer(Self.new(started: Self.started(true)))
        let model = phone(old: nil)
        model.phoneName = "Example phone"
        var page: URL?
        #expect(await model.signIn(at: server.origin) { page = $0; return try await sheet($0) })
        let sent = try #require(server.requests.first { $0.line == "POST /api/phone/sessions" }?.json as? [String: String])
        #expect(sent.keys.sorted() == ["code", "deviceName", "verifier"] && sent["code"] == Self.code && sent["deviceName"] == "Example phone")
        let challenge = Data(SHA256.hash(data: Data(try #require(sent["verifier"]).utf8))).base64URL
        #expect(page?.absoluteString == "\(server.origin)/signin?for=app&challenge=\(challenge)")
    }

    /// A recent sign-in: a new session replaces this phone's, which is signed out with its own token.
    @Test func signingInAgainReplacesTheSession() async throws {
        let server = StandInServer(Self.new(started: Self.started(true)))
        let model = phone(old: nil)
        _ = await model.signIn(at: server.origin, sheet: sheet)
        await model.didReceivePushToken(Data([0xab]))
        #expect(await model.signIn(at: server.origin, sheet: sheet))
        #expect(model.store.token == "ocp_2" && model.store.sessionId == "new-session-2")
        for _ in 0..<100 where !server.requests.contains(where: { $0.method == "DELETE" }) { try await Task.sleep(for: .milliseconds(20)) }
        #expect(server.requests.filter { $0.method == "DELETE" }.map { $0.headers["Authorization"] } == ["Bearer ocp_1"])
        #expect(server.requests.filter { $0.path == "/api/phone/session/push" }.map { $0.headers["Authorization"] } == ["Bearer ocp_1", "Bearer ocp_2"])
    }

    /// A TV's question is open until it's answered: its notification and the badge stay.
    @Test func aTVsQuestionCountsAsOpen() async throws {
        let log = NotificationLog(), question = "0b9e2f4a-6c1d-4e8b-9a37-5f2d8c1e6b41"
        let new = Self.new(started: Self.started(true))
        let server = StandInServer { request in
            guard request.line == "GET /api/inbox" else { return new(request) }
            return .ok(#"""
            {"items":[{"id":"\#(Self.item)","kind":"completion","child":{"id":"k","name":"Robin","color":"sky"},"title":"Tidy room","submittedAt":"2026-11-07T10:00:00Z"}],
             "tvs":{"serverTime":"2026-11-07T10:06:00Z","children":[],"tvs":[{"id":"tv","name":"Den TV","session":null,
                    "prompt":{"id":"\#(question)","version":1,"source":"router","createdAt":"2026-11-07T10:05:00Z"}}]}}
            """#)
        }
        let model = phone(old: nil, log: log)
        #expect(await model.signIn(at: server.origin, sheet: sheet))
        await model.refresh()
        #expect(model.pendingCount == 2)
        for _ in 0..<100 where log.synced.last?.count != 2 { try await Task.sleep(for: .milliseconds(20)) }
        #expect(log.synced.last?.ids == [Self.item, question] && log.synced.last?.count == 2)
    }

    @Test func aTVsQuestionIsAnsweredOnceWithAButton() async throws {
        let log = NotificationLog(), robin = "0195f2d4-0000-7000-8000-0000000000c1"
        let new = Self.new(started: Self.started(true))
        let server = StandInServer(new)
        let model = phone(old: nil, log: log)
        #expect(await model.signIn(at: server.origin, sheet: sheet))
        let question = try push(["type": "approval.pending", "itemId": Self.item, "kind": "tv", "version": 1, "pendingCount": 1])
        let path = "POST /api/tv-prompts/\(Self.item)/answer", shown = Date(timeIntervalSince1970: 1_800_000_000)
        func answers(_ answer: StandInServer.Answer) { server.answer { $0.line == path ? answer : new($0) } }
        func keys() -> [String?] { server.requests.filter { $0.line == path }.map { $0.headers["Idempotency-Key"] } }

        // About this child only: the question still waits.
        answers(.error(409, "no_tv_time"))
        #expect(await model.handleTVAction(.child(robin), push: question, shown: shown) == .failed)
        #expect(log.removed.isEmpty && log.posted.map(\.title) == [ParentModel.timeNotSentTitle])
        answers(.ok(#"{"prompt":{"id":"\#(Self.item)","version":2,"state":"answered"},"session":null}"#))
        #expect(await model.handleTVAction(.child(robin), push: question, shown: shown) == .done)
        #expect(log.removed == [Self.item])
        let sent = try #require(server.requests.last { $0.line == path }?.json)
        #expect(sent.keys.sorted() == ["answer", "childId", "expectedVersion"] && sent["answer"] as? String == "child" && sent["childId"] as? String == robin)
        #expect(await model.handleTVAction(.child(robin), push: question, shown: shown + 600) == .done)
        #expect(Set(keys()).count == 2 && keys()[0] == keys()[1], "one key for each notification and answer")

        answers(.error(409, "already_answered"))
        #expect(await model.handleTVAction(.notNow, push: question, shown: shown) == .alreadyHandled)
        #expect(log.posted.last?.title == ParentModel.alreadyHandledTitle)
        // The buttons of something else say nothing about a TV.
        #expect(await model.handleAction(.approve, push: question, shown: .now) == .failed)
        #expect(await model.handleTimeAction(.no, push: question, shown: .now) == .failed)
    }

    @Test func theWebViewGetsItsOwnCookie() async throws {
        let server = StandInServer(Self.new(started: Self.started(true)))
        let model = phone(old: nil)
        _ = await model.signIn(at: server.origin, sheet: sheet)
        let cookie = try #require(try await model.webSession().first)
        #expect(cookie.name == "__Host-session" && cookie.domain == server.origin.host() && cookie.path == "/" && cookie.isSecure && cookie.isHTTPOnly)
        // The app's own requests don't carry it.
        await model.refresh()
        #expect(server.requests.allSatisfy { $0.headers["Cookie"] == nil })

        server.answer { _ in .error(401, "unauthorized") }
        await #expect(throws: APIError.self) { try await model.webSession() }
        #expect(!model.isSignedIn, "removed in Manage: this phone has to sign in again")
    }

    /// Neither the phone's token nor a device's request follows a redirect.
    @Test func theTokenNeverGoesToAnotherHost() async {
        let elsewhere = StandInServer { _ in .ok(#"{"started":true,"items":[]}"#) }
        let old = StandInServer(Self.old), new = StandInServer(Self.new(started: .redirect(to: elsewhere.origin)))
        let model = phone(old: old)
        #expect(await model.connect(new.origin.absoluteString, sheet: sheet))
        old.answer { _ in .redirect(to: elsewhere.origin) }
        await model.refresh()
        #expect(model.side == .old && model.isSignedIn)
        #expect(elsewhere.requests.isEmpty)
    }

    // MARK: Changing sides

    nonisolated static func started(_ started: Bool) -> StandInServer.Answer { BothServersTests.started(started) }

    @Test func thePhoneFollowsTheNewServerAndBack() async throws {
        let log = NotificationLog()
        let old = StandInServer(Self.old), new = StandInServer(Self.new(started: Self.started(false)))
        let model = phone(old: old, log: log)
        #expect(await model.connect(new.origin.absoluteString, sheet: sheet))
        #expect(model.side == .old && model.otherSide == .new && model.store.token == "ocp_old")
        #expect(!new.requests.contains { $0.path == "/api/inbox" }, "nothing else until it has started")
        let owner = model.webDataOwner

        new.answer { _ in .page(503) }
        await model.refresh()
        #expect(model.side == .old)

        new.answer(Self.new(started: Self.started(true)))
        await model.refresh()
        #expect(model.side == .new && model.store.token == "ocp_1" && model.isSignedIn)
        #expect(model.webDataOwner == owner, "the old server's sign-in stays in the web view for a way back")

        // A notification from before the change isn't decided on the other server.
        #expect(try await model.handleAction(.approve, push: push(["type": "approval.pending", "approvalId": Self.item, "approvalVersion": 3]), shown: .now) == .failed)
        #expect(log.removed == [Self.item] && log.posted.map(\.title) == [ParentModel.notSentTitle])
        #expect(!(old.requests + new.requests).contains { $0.path.hasSuffix("/approve") })

        await model.follow(.old)
        await model.refresh()
        #expect(model.side == .old && model.store.token == "ocp_old", "a choice by hand holds")

        await model.disconnect()
        #expect(model.origin == nil && model.stores.on(.new).token == nil && model.stores.on(.old).token == nil)
    }
}
