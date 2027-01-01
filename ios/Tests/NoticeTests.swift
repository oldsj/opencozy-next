import Foundation
import Testing
import UserNotifications
@testable import OpenCozy

/// What the notification extension does, and where it finds the phone's sign-in.
struct NoticeTests {
    static let item = "0b9e2f4a-6c1d-4e8b-9a37-5f2d8c1e6b40"
    static let robin = "0195f2d4-0000-7000-8000-0000000000c1"
    /// As the app's own build is signed for it.
    private let place = PhoneAccess.place(beside: Keychain(service: "org.opencozy.tests.\(UUID().uuidString)"))

    private var plain: UNNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = "Who’s watching TV?"
        content.body = "Open the app to see it."
        content.userInfo = ["opencozy": ["type": "approval.pending", "itemId": Self.item, "kind": "tv", "version": 1, "pendingCount": 1]]
        return content
    }

    @Test func anAnswerBecomesWordsAndButtons() async throws {
        let server = StandInServer { _ in
            .ok(#"""
            {"title":"Den TV: who’s watching?","text":"It stays off until somebody says so.","buttons":[
              {"does":"watch_parents","title":"Parents"},{"does":"watch_child","childId":"\#(Self.robin)","title":"Robin"},
              {"does":"something_newer","title":"Later"},{"does":"watch_not_now","title":"Not now"}]}
            """#)
        }
        #expect(PhoneAccess(origin: server.origin, token: "ocp_1").save(in: place))
        defer { PhoneAccess.forget(in: place) }
        var learned: UNNotificationCategory?
        let content = await Notice.content(for: plain, in: place, session: StandInServer.session) { learned = $0; return true }

        #expect(content.title == "Den TV: who’s watching?" && content.body == "It stays off until somebody says so.")
        #expect(ApprovalPush(userInfo: content.userInfo)?.version == 1)
        let category = try #require(learned)
        #expect(content.categoryIdentifier == category.identifier)
        #expect(category.actions.map(\.title) == ["Parents", "Robin", "Not now"])
        #expect(category.actions.map { NoticeAnswer(action: $0.identifier) } == [.watch(.parents), .watch(.child(Self.robin)), .watch(.notNow)])
        #expect(category.actions.allSatisfy { $0.options.isEmpty }, "they work on a locked phone")
        #expect(server.requests.map(\.line) == ["GET /api/phone/notifications/\(Self.item)"])
        #expect(server.requests.first?.headers["Authorization"] == "Bearer ocp_1")
    }

    @Test func everyAnswerOfTheContractHasAButton() {
        let all: [(String, NoticeAnswer)] = [("approve", .decide(.approve)), ("send_back", .decide(.reject)), ("time_30min", .time(.thirtyMinutes)),
                                            ("time_1h", .time(.oneHour)), ("time_all_day", .time(.allDay)), ("time_no", .time(.no)),
                                            ("watch_parents", .watch(.parents)), ("watch_child", .watch(.child(Self.robin))), ("watch_not_now", .watch(.notNow))]
        for (does, answer) in all {
            #expect(NoticeAnswer(Notice.Button(does: does, childId: does == "watch_child" ? Self.robin : nil, title: "")) == answer)
            #expect(NoticeAnswer(action: answer.action) == answer)
        }
    }

    @Test func withoutAnAnswerThePlainWordsStay() async {
        let answers: [StandInServer.Answer?] = [nil, .error(404, "not_found"), .error(401, "unauthorized"), .page(200), .page(502), .redirect(to: URL(string: "https://elsewhere.example.test")!)]
        for answer in answers {
            let server = StandInServer { _ in answer }
            #expect(PhoneAccess(origin: server.origin, token: "ocp_1").save(in: place))
            await expectPlain(plain)
            #expect(server.requests.count == 1)
            #expect(PhoneAccess.find(in: place) == .access(PhoneAccess(origin: server.origin, token: "ocp_1")), "only the app signs out")
        }
        // Nobody is signed in, or it is from the old server.
        PhoneAccess.forget(in: place)
        await expectPlain(plain)
        let server = StandInServer { _ in .ok(#"{"title":"x","text":"x","buttons":[]}"#) }
        #expect(PhoneAccess(origin: server.origin, token: "ocp_1").save(in: place))
        defer { PhoneAccess.forget(in: place) }
        let old = UNMutableNotificationContent()
        (old.title, old.userInfo) = ("Who’s watching TV?", ["opencozy": ["type": "approval.pending", "approvalId": Self.item, "approvalVersion": 1]])
        await expectPlain(old)
        #expect(server.requests.isEmpty)
    }

    private func expectPlain(_ plain: UNNotificationContent) async {
        let content = await Notice.content(for: plain, in: place, session: StandInServer.session) { _ in true }
        #expect(content.title == plain.title && content.body == plain.body && content.categoryIdentifier.isEmpty)
    }

    // MARK: The sign-in

    private func signedInBefore(shared: Keychain? = nil) -> ParentStore {
        let unique = "org.opencozy.tests.\(UUID().uuidString)"
        let store = ParentStore(keychain: Keychain(service: unique), shared: shared, defaultsSuite: unique)
        // As the app before the extension wrote it, for both servers.
        store.keychain.set("ocp_old", for: "parent-session.v1")
        store.keychain.set("ocp_new", for: "new.parent-session.v1")
        store.on(.new).baseURL = URL(string: "https://opencozy.example.test")!
        return store
    }

    @Test func theSignInMovesOnceAndIsntLost() {
        let store = signedInBefore(), new = store.on(.new)
        #expect(PhoneAccess.find(in: store.shared) == .nothing)
        #expect(new.token == "ocp_new")
        let access = PhoneAccess(origin: URL(string: "https://opencozy.example.test")!, token: "ocp_new")
        #expect(PhoneAccess.find(in: store.shared) == .access(access))
        #expect(store.keychain.find("new.parent-session.v1") == .nothing, "one copy")
        #expect(new.token == "ocp_new")
        // The old server's stays where only the app can read it.
        #expect(store.on(.old).token == "ocp_old" && store.keychain.string(for: "parent-session.v1") == "ocp_old")

        new.token = "ocp_newer"
        #expect(new.token == "ocp_newer" && store.keychain.find("new.parent-session.v1") == .nothing)
        new.token = nil
        #expect(new.token == nil && PhoneAccess.find(in: store.shared) == .nothing)
        #expect(store.on(.old).token == "ocp_old")
        store.on(.old).token = nil
    }

    @Test func aSignInThatCantBeSharedStaysWhereItWas() {
        // No build is signed for this group.
        let store = signedInBefore(shared: Keychain(service: "org.opencozy.tests", group: "someone.elses.group")), new = store.on(.new)
        for _ in 0..<2 {
            #expect(new.token == "ocp_new" && store.keychain.string(for: "new.parent-session.v1") == "ocp_new")
        }
        new.token = "ocp_newer"
        #expect(new.token == "ocp_newer")
        new.token = nil
        #expect(new.token == nil)
        store.on(.old).token = nil
    }
}
