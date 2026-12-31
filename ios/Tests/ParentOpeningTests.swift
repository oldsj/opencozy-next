import DeviceActivity
import Foundation
import Testing
@testable import OpenCozy

/// "Open for 30 minutes", behind the PIN. It always ends, only what should ends it early, and the
/// child's own time and "One more minute" stay as they were.
struct ParentOpeningTests {
    private static let start = ClockReading(wall: Date(timeIntervalSince1970: 1_800_000_000), monotonic: 5_000, bootSession: "boot-a", timeZone: "UTC")
    private static func at(_ minutes: Double) -> ClockReading { start.advanced(by: minutes * 60) }
    private static func until(_ minutes: Double) -> ScreenTimeLock.Outcome { .unlocked(until: at(minutes).wall) }

    private let system = StandInSystem()
    private let lock: ScreenTimeLock
    private var store: SharedStore { lock.store }

    init() throws { lock = try system.lock() }

    // MARK: It ends

    @Test func theSystemHasAScheduleThatEndsIt() {
        #expect(lock.reconcile(clock: Self.at(0)) == .shielded)
        #expect(lock.openForParent(clock: Self.at(0)) == Self.until(30))
        #expect(lock.openedByParent(clock: Self.at(0)) == Self.at(30).wall)
        #expect(system.end(of: .grant) == Self.at(30).wall)
        #expect(system.end(of: .backstop) == Self.at(31).wall)
        #expect(lock.reconcile(clock: Self.at(0), context: .intervalStart) == Self.until(30))
        #expect(lock.reconcile(clock: Self.at(29)) == Self.until(30))
        // The app is closed: the monitor's callback, a moment early or a minute late.
        #expect(lock.reconcile(clock: Self.at(29.95), context: .intervalEnd) == .shielded)
        #expect(lock.reconcile(clock: Self.at(31), context: .intervalEnd) == .shielded)
        #expect(lock.reconcile(clock: Self.at(31)) == .shielded)
    }

    nonisolated static let changes: [@Sendable (inout ClockReading) -> Void] = [
        { $0.bootSession = "boot-b"; $0.monotonic = 20 }, { $0.wall += 3600 }, { $0.wall -= 3600 }, { $0.timeZone = "Asia/Tokyo" }
    ]

    @Test(arguments: changes.indices, [LockDecision.Context.ordinary, .intervalStart, .intervalEnd])
    func aRestartOrAChangedClockEndsIt(change: Int, context: LockDecision.Context) {
        lock.openForParent(clock: Self.at(0))
        var clock = Self.at(5)
        Self.changes[change](&clock)
        #expect(lock.reconcile(clock: clock, context: context) == .shielded)
        #expect(lock.openedByParent(clock: clock) == nil)
        // The app has seen it: a clock that is put right again doesn't bring it back.
        lock.reconcile(clock: clock)
        #expect(lock.reconcile(clock: Self.at(6)) == .shielded)
    }

    @Test func aRefusedScheduleLeavesItLocked() {
        system.refuses = .max
        #expect(lock.openForParent(clock: Self.at(0)) == .shielded)
        #expect(lock.openedByParent(clock: Self.at(0)) == nil)
        system.refuses = 0
        #expect(lock.reconcile(clock: Self.at(1)) == .shielded, "nor does it open later")
    }

    /// However often it refuses: the schedule of the child's own time is still there.
    @Test(arguments: [1, 2, .max])
    func aRefusedScheduleLeavesTheChildsTimeAlone(times: Int) {
        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0))
        system.refuses = times
        #expect(lock.openForParent(clock: Self.at(1)) == Self.until(20))
        #expect(lock.openedByParent(clock: Self.at(1)) == nil)
        #expect(lock.reconcile(clock: Self.at(2)) == Self.until(20))
        #expect(system.end(of: .grant) == Self.at(20).wall)
    }

    /// Never open without a schedule: here the system has lost the child's one too.
    @Test func refusedWithNoScheduleLeftItLocks() {
        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0))
        system.schedules = [:]
        system.refuses = .max
        #expect(lock.openForParent(clock: Self.at(1)) == .shielded)
        #expect(lock.reconcile(clock: Self.at(2)) == .shielded)
    }

    /// "Lock now" needs a schedule for the child's own time, which ends earlier. Refused, it locks,
    /// and that time is still there for the next try.
    @Test(arguments: [1, 2])
    func aRefusalAtLockNowKeepsTheChildsTime(times: Int) {
        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0))
        lock.openForParent(clock: Self.at(1))
        system.refuses = times
        #expect(lock.closeForParent(clock: Self.at(2)) == .shielded)
        #expect(lock.childsTime(clock: Self.at(2)) == Self.at(20).wall)
        #expect(!OneMoreMinute.isAvailable(store: store, clock: Self.at(2)), "its time isn't over")
        system.refuses = 0
        #expect(lock.reconcile(clock: Self.at(3)) == Self.until(20))
        #expect(system.end(of: .grant) == Self.at(20).wall)
        #expect(lock.reconcile(clock: Self.at(20), context: .intervalEnd) == .shielded)
    }

    @Test func pressedAgainItIsThirtyMinutesFromThen() {
        lock.openForParent(clock: Self.at(0))
        #expect(lock.openForParent(clock: Self.at(10)) == Self.until(40))
        #expect(system.end(of: .grant) == Self.at(40).wall)
        #expect(lock.reconcile(clock: Self.at(40)) == .shielded)
    }

    /// Arming replaces the schedule of the child's time, whose end may be called at once, or late.
    @Test func theEndOfTheReplacedScheduleDoesNotEndIt() {
        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0))
        lock.openForParent(clock: Self.at(5))
        #expect(lock.reconcile(clock: Self.at(5.0625), context: .intervalEnd) == Self.until(35))
        #expect(lock.reconcile(clock: Self.at(6), context: .intervalEnd) == Self.until(35))
        #expect(system.end(of: .grant) == Self.at(35).wall)
    }

    // MARK: Beside the child's own time

    @Test func whicheverEndsLaterCounts() {
        lock.update(unlockedUntil: Self.at(10).wall, clock: Self.at(0))
        #expect(lock.openForParent(clock: Self.at(0)) == Self.until(30))
        #expect(lock.update(unlockedUntil: Self.at(60).wall, clock: Self.at(1)) == Self.until(60))
        #expect(lock.childsTime(clock: Self.at(1)) == Self.at(60).wall)
        #expect(lock.reconcile(clock: Self.at(31)) == Self.until(60), "its end doesn't cut the child's time short")
    }

    @Test func aSyncThatSaysNoTimeDoesNotEndIt() {
        lock.openForParent(clock: Self.at(0))
        #expect(lock.update(unlockedUntil: nil, clock: Self.at(1)) == Self.until(30))
        #expect(system.end(of: .grant) == Self.at(30).wall)
    }

    @Test func lockNowEndsOnlyTheParentsThirtyMinutes() {
        lock.openForParent(clock: Self.at(0))
        #expect(lock.closeForParent(clock: Self.at(1)) == .shielded)

        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(2))
        lock.openForParent(clock: Self.at(2))
        #expect(lock.closeForParent(clock: Self.at(3)) == Self.until(20))
        #expect(system.end(of: .grant) == Self.at(20).wall)
    }

    @Test func aRefusalEndsIt() {
        lock.openForParent(clock: Self.at(0))
        lock.lockNow()
        #expect(store.openedByParent == nil)
        #expect(Set(system.activities) == Set(DeviceActivityName.rounds), "only the rounds go on: they lock")
        #expect(lock.reconcile(clock: Self.at(1)) == .shielded)
    }

    /// Only the end of a server's window gives another minute.
    @Test func itGivesNoOtherMinute() {
        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0))
        lock.reconcile(clock: Self.at(20))
        lock.useOneMoreMinute(clock: Self.at(21))
        lock.reconcile(clock: Self.at(23))
        let (time, events) = (store.unlockState, store.pendingEvents)

        lock.openForParent(clock: Self.at(24))
        lock.reconcile(clock: Self.at(54))
        #expect(!OneMoreMinute.isAvailable(store: store, clock: Self.at(55)))
        lock.openForParent(clock: Self.at(56))
        lock.closeForParent(clock: Self.at(57))
        #expect(!OneMoreMinute.isAvailable(store: store, clock: Self.at(58)))
        #expect(store.unlockState == time && store.pendingEvents == events)
    }

    /// Nor does it take the one that is there.
    @Test func itKeepsTheMinuteThatIsLeft() {
        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0))
        lock.reconcile(clock: Self.at(20))
        lock.openForParent(clock: Self.at(21))
        lock.closeForParent(clock: Self.at(22))
        #expect(OneMoreMinute.isAvailable(store: store, clock: Self.at(23)))
    }

    // MARK: What it needs

    @Test func withoutChosenAppsNothingIsStored() {
        store.selectionData = nil
        #expect(lock.openForParent(clock: Self.at(0)) == .noSelection)
        #expect(store.openedByParent == nil)
    }
}

/// What the app hears while the parent's 30 minutes run, through the real lock.
@MainActor
struct ParentOpeningSyncTests {
    private func opened(_ api: any OpenCozyAPI) async throws -> AppModel {
        let model = AppModel(preview: api, config: BothServersTests.isolatedConfig(), lock: try StandInSystem().lock())
        #expect(await model.openForParent() == nil)
        #expect(isOpen(model))
        return model
    }

    /// Open for what the parent opened, and nothing else.
    private func isOpen(_ model: AppModel) -> Bool {
        guard case .unlocked(let until) = model.lockOutcome, let opened = model.openedByParentUntil else { return false }
        return abs(until.timeIntervalSince(opened)) < 1 && (29 * 60...30 * 60 + 1).contains(until.timeIntervalSinceNow)
    }

    /// No time, time that a parent ended elsewhere, no connection, somebody else's page.
    @Test func onlyTheServersOwnRefusalEndsIt() async throws {
        let server = StandInServer(LockTests.answers(minutes: 45))
        let model = try await opened(server.deviceAPI())
        await model.refresh()
        #expect(try #require(model.unlockedUntil).timeIntervalSinceNow > 44 * 60, "the child's own time ends later")
        let goesOn: [StandInServer.Answers] = [LockTests.answers(minutes: nil), LockTests.answers(minutes: nil, ending: LockTests.window),
                                               { _ in nil }, { _ in .page(401) }, { _ in .page(403) }]
        for answers in goesOn {
            server.answer(answers)
            await model.refresh()
            #expect(isOpen(model))
        }
        #expect(!LockTests.confirmations(server).isEmpty, "the child gets the ended time back")
        server.answer { _ in .error(401, "unauthorized") }
        await model.refresh()
        #expect(model.lockOutcome == .shielded && model.openedByParentUntil == nil)
    }

    /// The parent is told, and it doesn't open later, when nobody expects it.
    @Test func withoutACallFromIOSItDoesNotOpen() async throws {
        let system = StandInSystem(), lock = try system.lock()
        system.calls = false
        let model = AppModel(preview: FixtureAPI(), config: BothServersTests.isolatedConfig(), lock: lock)
        model.monitorDelay = .zero
        #expect(await model.openForParent() != nil)
        lock.monitorCalled()
        #expect(lock.reconcile(context: .intervalStart) == .shielded)
        #expect(model.openedByParentUntil == nil)
    }

    @Test func anotherChildEndsIt() async throws {
        let model = try await opened(FixtureAPI())
        model.lock.store.childId = "00000000-0000-4000-8000-0000000000c2"
        await model.refresh()
        #expect(model.childId == FixtureAPI.childId)
        #expect(model.lockOutcome == .shielded && model.openedByParentUntil == nil)
    }

    @Test func unpairingEndsIt() async throws {
        let model = try await opened(FixtureAPI())
        model.unpair()
        #expect(model.lockOutcome == .shielded && model.openedByParentUntil == nil)
    }

    /// Paired again with the same server it goes on; with another one it ends.
    @Test func pairingWithAnotherServerEndsIt() async throws {
        let model = try await opened(FixtureAPI())
        func pair(_ origin: String) async throws {
            _ = try await model.pair(.code(origin: URL(string: origin)!, code: "ABCD-EFGH"), deviceName: "Tablet",
                                     pairing: PairingFlowTests.FakePairing(recorder: PairingFlowTests.Recorder()))
        }
        try await pair("https://opencozy.example.test")
        try await pair("https://opencozy.example.test")
        #expect(isOpen(model))
        try await pair("https://other.example.test")
        #expect(model.lockOutcome == .shielded && model.openedByParentUntil == nil)
    }
}
