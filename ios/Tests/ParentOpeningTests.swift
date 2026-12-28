import DeviceActivity
import FamilyControls
import Foundation
import ManagedSettings
import Testing
@testable import OpenCozy

/// "Open for 30 minutes", behind the PIN. It always ends, only what should ends it early, and the
/// child's own time and "One more minute" stay as they were.
struct ParentOpeningTests {
    /// Keeps schedules as the system would, or refuses them.
    private final class System: LockSchedules {
        var schedules: [DeviceActivityName: DeviceActivitySchedule] = [:]
        var refuses = 0
        struct Refused: Error {}

        var activities: [DeviceActivityName] { Array(schedules.keys) }
        func schedule(for activity: DeviceActivityName) -> DeviceActivitySchedule? { schedules[activity] }
        func startMonitoring(_ activity: DeviceActivityName, during schedule: DeviceActivitySchedule,
                             events: [DeviceActivityEvent.Name: DeviceActivityEvent]) throws {
            if refuses > 0 { refuses -= 1; throw Refused() }
            schedules[activity] = schedule
        }
        func stopMonitoring(_ activities: [DeviceActivityName]) { activities.forEach { schedules[$0] = nil } }

        func end(of activity: DeviceActivityName) -> Date? { schedules[activity].flatMap { Calendar.current.date(from: $0.intervalEnd) } }
    }

    private static let start = ClockReading(wall: Date(timeIntervalSince1970: 1_800_000_000), monotonic: 5_000, bootSession: "boot-a", timeZone: "UTC")
    private static func at(_ minutes: Double) -> ClockReading { start.advanced(by: minutes * 60) }
    private static func until(_ minutes: Double) -> ScreenTimeLock.Outcome { .unlocked(until: at(minutes).wall) }

    private let system: System
    private let lock: ScreenTimeLock
    private var store: SharedStore { lock.store }

    /// An iPad with one category locked. The token is made up.
    init() throws {
        let system = System()
        self.system = system
        lock = ScreenTimeLock(store: SharedStore(suiteName: "opencozy.tests.\(UUID().uuidString)"), schedules: { system })
        var chosen = FamilyActivitySelection()
        chosen.categoryTokens = [try JSONDecoder().decode(ActivityCategoryToken.self, from: Data(#"{"data":"Z2FtZXM="}"#.utf8))]
        try lock.saveSelection(chosen)
    }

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

    @Test func aRefusedScheduleLeavesTheChildsTimeAlone() {
        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0))
        system.refuses = 1
        #expect(lock.openForParent(clock: Self.at(1)) == Self.until(20))
        #expect(lock.openedByParent(clock: Self.at(1)) == nil)
        #expect(system.end(of: .grant) == Self.at(20).wall)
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
        #expect(store.openedByParent == nil && system.schedules.isEmpty)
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

    /// Also on an iPad that isn't paired, so that nobody turns the clock back meanwhile.
    @Test func theClockCannotBeSetWhileItRuns() {
        lock.openForParent(clock: Self.at(0))
        #expect(store.followsServerTime)
        lock.reconcile(clock: Self.at(31))
        #expect(!store.followsServerTime)
    }
}

/// What the app hears while the parent's 30 minutes run.
@MainActor
struct ParentOpeningSyncTests {
    private func opened(_ api: (any OpenCozyAPI)?, config: AppConfig = BothServersTests.isolatedConfig()) -> AppModel {
        let model = AppModel(preview: api, config: config)
        OpenedByParent.start(store: model.lock.store, clock: .now())
        return model
    }

    /// No time, time that a parent ended elsewhere, no connection, somebody else's page.
    @Test func onlyTheServersOwnRefusalEndsIt() async {
        let server = StandInServer(LockTests.answers(minutes: 45))
        let model = opened(server.deviceAPI())
        await model.refresh()
        let goesOn: [StandInServer.Answers] = [LockTests.answers(minutes: nil), LockTests.answers(minutes: nil, ending: LockTests.window),
                                               { _ in nil }, { _ in .page(401) }, { _ in .page(403) }]
        for answers in goesOn {
            server.answer(answers)
            await model.refresh()
            #expect(model.lock.openedByParent() != nil)
        }
        #expect(!LockTests.confirmations(server).isEmpty, "the child gets the ended time back")
        server.answer { _ in .error(401, "unauthorized") }
        await model.refresh()
        #expect(model.lock.openedByParent() == nil)
        #expect(model.openedByParentUntil == nil)
    }

    @Test func anotherChildEndsIt() async {
        let model = opened(FixtureAPI())
        model.lock.store.childId = "00000000-0000-4000-8000-0000000000c2"
        await model.refresh()
        #expect(model.childId == FixtureAPI.childId)
        #expect(model.lock.openedByParent() == nil)
    }

    @Test func unpairingEndsIt() {
        let model = opened(FixtureAPI())
        model.unpair()
        #expect(model.lock.openedByParent() == nil)
    }

    /// Paired again with the same server it goes on; with another one it ends.
    @Test func pairingWithAnotherServerEndsIt() async throws {
        let model = opened(FixtureAPI())
        func pair(_ origin: String) async throws {
            _ = try await model.pair(.code(origin: URL(string: origin)!, code: "ABCD-EFGH"), deviceName: "Tablet",
                                     pairing: PairingFlowTests.FakePairing(recorder: PairingFlowTests.Recorder()))
        }
        try await pair("https://opencozy.example.test")
        try await pair("https://opencozy.example.test")
        #expect(model.lock.openedByParent() != nil)
        try await pair("https://other.example.test")
        #expect(model.lock.openedByParent() == nil)
    }
}
