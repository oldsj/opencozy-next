import Foundation
import Testing
@testable import OpenCozy

/// What keeps a child's iPad locked, and what must not lock it: time runs to the end the server
/// confirmed, only OpenCozy's own refusal ends it, and a parent's "end it" is confirmed once the
/// earlier end is in place.
@MainActor
struct LockTests {
    nonisolated static let childId = "0195f2d4-0000-7000-8000-0000000000c1"
    nonisolated static let window = "0195f2d4-0000-7000-8000-0000000000f1"
    nonisolated static let windowBehind = "0195f2d4-0000-7000-8000-0000000000f2"

    /// The server while a child has `minutes` left and a parent has ended `ending`.
    nonisolated static func answers(minutes: Double?, ending: String? = nil, confirm: StandInServer.Answer? = .noContent) -> StandInServer.Answers {
        { request in
            let now = Date()
            switch request.path {
            case "/api/device":
                return .ok(DevicesWireTests.deviceSelf.replacingOccurrences(of: "2026-11-15T10:05:01Z", with: now.ISO8601Format()))
            case "/api/device/screen-time/locked":
                return confirm
            default:
                let until = minutes.map { #""unlockedUntil":"\#(now.addingTimeInterval($0 * 60).ISO8601Format())","# } ?? ""
                let ended = ending.map { #""ending":{"window":"\#($0)","until":"\#(now.addingTimeInterval(2700).ISO8601Format())","refundSeconds":600},"# } ?? ""
                return .ok(#"{"serverTime":"\#(now.ISO8601Format())","childId":"\#(childId)",\#(until)\#(ended)"bankedSeconds":0,"windows":[]}"#)
            }
        }
    }

    nonisolated static func confirmations(_ server: StandInServer) -> [StandInServer.Request] {
        server.requests.filter { $0.line == "POST /api/device/screen-time/locked" }
    }

    /// A paired iPad with 45 minutes running.
    private func unlocked() async -> (AppModel, StandInServer) {
        let server = StandInServer(Self.answers(minutes: 45))
        let model = AppModel(preview: server.deviceAPI())
        await model.refresh()
        return (model, server)
    }

    @Test func runningTimeRunsToItsEnd() async throws {
        let (model, server) = await unlocked()
        let left = try #require(model.unlockedUntil).timeIntervalSinceNow
        #expect((44 * 60...45 * 60 + 1).contains(left))
        #expect(Self.confirmations(server).isEmpty, "nothing was ended")
    }

    nonisolated static let notARefusal: [StandInServer.Answer?] = [
        nil, .page(200), .page(401), .page(403), .page(502), .error(503, "unavailable"), .error(409, "not_started"),
        .error(401, "something_else"), .error(403, "unauthorized"),
        .init(status: 403, body: #"{"title":"Error 1020","status":403,"error_code":1020}"#),
        .init(status: 401, body: #"{"error":"Unauthorized."}"#), .init(status: 403, body: "")
    ]

    @Test(arguments: notARefusal)
    func nothingElseLocks(answer: StandInServer.Answer?) async {
        let (model, server) = await unlocked()
        let until = model.unlockedUntil
        server.answer { _ in answer }
        await model.refresh()
        #expect(model.syncFailed)
        #expect(until != nil && model.unlockedUntil == until)
        #expect(model.accessProblem == nil)
    }

    @Test(arguments: [(401, "unauthorized"), (403, "forbidden")])
    func openCozysOwnRefusalLocks(status: Int, code: String) async {
        let (model, server) = await unlocked()
        server.answer { _ in .error(status, code) }
        await model.refresh()
        #expect(model.unlockedUntil == nil)
        #expect(model.accessProblem != nil)
    }

    /// All of it ended, or only what was queued behind the next 10 minutes: the earlier end counts
    /// first, and only then is the server told.
    @Test(arguments: [nil, 10.0] as [Double?])
    func theEarlierEndCountsBeforeItIsConfirmed(minutesLeft: Double?) async throws {
        @MainActor final class Seen { var model: AppModel?; var untilWhenConfirming: [Date?] = [] }
        struct WatchingAPI: OpenCozyAPI {
            let http: HTTPOpenCozyAPI
            let seen: Seen
            func device() async throws -> DeviceInfo { try await http.device() }
            func screenTime(childId: String) async throws -> (ScreenTime, receivedAt: Date) { try await http.screenTime(childId: childId) }
            func confirmLocked(window: String) async throws {
                await MainActor.run { seen.untilWhenConfirming.append(seen.model?.unlockedUntil) }
                try await http.confirmLocked(window: window)
            }
        }
        let server = StandInServer(Self.answers(minutes: 45))
        let seen = Seen()
        let model = AppModel(preview: WatchingAPI(http: server.deviceAPI(), seen: seen))
        seen.model = model
        await model.refresh()

        server.answer(Self.answers(minutes: minutesLeft, ending: Self.window))
        await model.refresh()
        #expect(seen.untilWhenConfirming.count == 1)
        let told = try #require(seen.untilWhenConfirming.first)
        #expect((told == nil) == (minutesLeft == nil))
        if let told { #expect(told.timeIntervalSinceNow < 11 * 60) }
    }

    /// The same request until the server answers, also after a restart.
    @Test func theConfirmationIsRepeatedUntilAnswered() async {
        let server = StandInServer(Self.answers(minutes: nil, ending: Self.window, confirm: .page(403)))
        func syncAfterRestart() async -> AppModel {
            let model = AppModel(preview: server.deviceAPI())
            model.confirmRetryDelay = .zero
            await model.refresh()
            return model
        }
        #expect(await syncAfterRestart().syncFailed)
        server.answer(Self.answers(minutes: nil, ending: Self.window))
        #expect(await !syncAfterRestart().syncFailed)

        let sent = Self.confirmations(server)
        #expect(sent.map { $0.json as? [String: String] } == Array(repeating: ["window": Self.window], count: 4))
        // It names the device, because a child's other iPad confirms the same window.
        #expect(Set(sent.map { $0.headers["Idempotency-Key"] }) == ["locked:\(StandInServer.deviceId):\(Self.window)"])
    }

    /// An answer means "heard", not "banked": the window may have been over by then. The iPad asks
    /// again, and the next window to drop is confirmed on its own.
    @Test func afterAnAnswerTheNextWindowIsConfirmedToo() async {
        let server = StandInServer(Self.answers(minutes: nil))
        server.answer { [unowned server] request in
            let told = Self.confirmations(server).compactMap { $0.json["window"] as? String }
            let next = [Self.window, Self.windowBehind].first { !told.contains($0) }
            return Self.answers(minutes: nil, ending: next)(request)
        }
        let model = AppModel(preview: server.deviceAPI())
        await model.refresh()
        let sent = Self.confirmations(server)
        #expect(sent.map { $0.json["window"] as? String } == [Self.window, Self.windowBehind])
        #expect(Set(sent.map { $0.headers["Idempotency-Key"] }).count == 2)
        #expect(server.requests.last?.path.hasSuffix("/screen-time") == true)
        #expect(!model.syncFailed)
    }

    /// The date and time can't be set by hand while apps are chosen, also on an iPad that isn't
    /// paired: a parent can open that one too. Without chosen apps they can.
    @Test func theClockRuleGoesWithTheChosenApps() throws {
        let lock = try StandInSystem().lock()
        #expect(lock.needsAutomaticClock == true, "never paired")
        lock.update(unlockedUntil: Date().addingTimeInterval(600))
        lock.lockNow()
        #expect(lock.needsAutomaticClock == true, "unpaired")
        lock.store.selectionData = nil
        #expect(lock.needsAutomaticClock == false)
        lock.store.selectionData = Data("not a selection".utf8)
        #expect(lock.needsAutomaticClock == nil, "can't be read, so it stays as it is")
        #expect(ScreenTimeLock(store: SharedStore(suiteName: nil)).needsAutomaticClock == nil)
    }

    @Test func aRefusedUploadDoesNotHideAParentsEnd() async {
        let (model, server) = await unlocked()
        model.lock.store.enqueue(ScreenTimeEvent(id: "0195f2d4-0000-7000-8000-0000000000e1", kind: .oneMoreMinute, at: .now()))
        server.answer { $0.path == "/api/device/screen-time-events" ? .error(400, "invalid") : Self.answers(minutes: nil, ending: Self.window)($0) }
        await model.refresh()
        #expect(model.unlockedUntil == nil)
        #expect(!Self.confirmations(server).isEmpty)
    }
}
