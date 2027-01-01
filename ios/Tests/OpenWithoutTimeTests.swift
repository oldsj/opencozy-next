import DeviceActivity
import FamilyControls
import Foundation
import Testing
@testable import OpenCozy

/// The ways to a device that is open with no time left: each is closed, or parents hear of it.
struct OpenWithoutTimeTests {
    private static let start = ClockReading(wall: Date(timeIntervalSince1970: 1_800_000_000), monotonic: 5_000, bootSession: "boot-a", timeZone: "UTC")
    private static func at(_ minutes: Double) -> ClockReading { start.advanced(by: minutes * 60) }

    private let system = StandInSystem()
    private let lock: ScreenTimeLock

    init() throws { lock = try system.lock() }

    /// Every callback of the window is lost, and the app is closed.
    @Test func anHourlyRoundLocksWhatNothingElseDid() {
        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0))
        #expect(lock.reconcile(clock: Self.at(10), context: .intervalStart) == .unlocked(until: Self.at(20).wall), "it leaves running time alone")
        #expect(lock.store.openUntil == Self.at(20).wall)
        #expect(lock.reconcile(clock: Self.at(60), context: .intervalStart) == .shielded)
        #expect(lock.store.openUntil == nil)
    }

    /// iOS takes the schedule that locks again, but doesn't call the monitor.
    @Test func itStaysLockedUntilTheMonitorWasCalled() {
        system.calls = false
        #expect(lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0)) == .shielded)
        #expect(lock.reconcile(clock: Self.at(2)) == .shielded, "however often the app looks")
        #expect(lock.waitsForMonitor(clock: Self.at(2)))
        #expect(DeviceLockReport(lock, permitted: true, clock: Self.at(2)).openSeconds == 18 * 60, "it may open when the app can't say so")
        // The call comes, with the app closed.
        lock.monitorCalled()
        #expect(lock.reconcile(clock: Self.at(3), context: .intervalStart) == .unlocked(until: Self.at(20).wall))
        #expect(lock.store.openUntil == Self.at(20).wall)
        #expect(lock.update(unlockedUntil: Self.at(40).wall, clock: Self.at(4)) == .unlocked(until: Self.at(40).wall), "it is open already")
        #expect(lock.reconcile(clock: Self.at(40), context: .intervalEnd) == .shielded)
        // The second schedule is missing: it is armed again, and the call still counts.
        lock.update(unlockedUntil: Self.at(48).wall, clock: Self.at(41))
        system.schedules[.backstop] = nil
        lock.monitorCalled()
        #expect(lock.reconcile(clock: Self.at(42)) == .unlocked(until: Self.at(48).wall))
        #expect(system.activities.contains(.backstop))
        lock.reconcile(clock: Self.at(48))
        // A call that comes after the time was ended opens nothing, and one for the last time doesn't count for the next.
        #expect(lock.update(unlockedUntil: Self.at(90).wall, clock: Self.at(50)) == .shielded)
        lock.update(unlockedUntil: nil, clock: Self.at(51))
        lock.monitorCalled()
        #expect(lock.reconcile(clock: Self.at(51), context: .intervalStart) == .shielded)
        #expect(lock.update(unlockedUntil: Self.at(95).wall, clock: Self.at(52)) == .shielded)
    }

    @Test func theRoundsCallEveryHourOfEveryDay() {
        lock.reconcile(clock: Self.at(0))
        let rounds = DeviceActivityName.rounds.compactMap { system.schedules[$0] }
        #expect(!rounds.contains { !$0.repeats })
        #expect(rounds.flatMap { [$0.intervalStart.hour!, $0.intervalEnd.hour!] }.sorted() == Array(0..<24))
        // With a window, its backstop and the self-test it stays under Apple's 20.
        #expect(rounds.count + 3 <= 20)
        // The system lost one: the next look puts it back.
        system.schedules[DeviceActivityName.rounds[3]] = nil
        lock.reconcile(clock: Self.at(1))
        #expect(Set(system.activities).isSuperset(of: DeviceActivityName.rounds))
    }

    /// More single apps than one store takes.
    @Test func manyAppsAreSpreadAndNoneIsLeftOut() {
        let apps = Set((0..<120).map { String($0) })
        let plan = ShieldPlan.make(applications: apps, categories: Set<Int>(), alwaysAllowed: ["7"])
        let groups = plan.groups { $0 }
        #expect(groups.map(\.count) == [50, 50, 19])
        #expect(groups.reduce(into: Set()) { $0.formUnion($1) } == apps.subtracting(["7"]))
        #expect(plan.groups { $0 } == groups)
        #expect(ShieldPlan.make(applications: [], categories: [1], alwaysAllowed: apps).categoryExceptions.count == 50)
    }

    @Test func itKnowsSinceWhenItWasOpenTooLong() {
        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0))
        #expect(lock.openTooLongSince(clock: Self.at(19)) == nil)
        #expect(lock.openTooLongSince(clock: Self.at(24)) == nil, "a callback may take a moment")
        #expect(lock.openTooLongSince(clock: Self.at(60)) == Self.at(20).wall)
        // Off since before the end, and on again for ten minutes.
        var restarted = Self.at(300)
        (restarted.bootSession, restarted.monotonic) = ("boot-b", 600)
        #expect(lock.openTooLongSince(clock: restarted) == Self.at(290).wall)
        lock.reconcile(clock: Self.at(60))
        #expect(lock.openTooLongSince(clock: Self.at(90)) == nil, "it is locked")
    }

    @Test func afterThePermissionWasGoneTheAppsHaveToBeChosenAgain() throws {
        #expect(!lock.needsApps)
        lock.permissionLost()
        #expect(lock.needsApps)
        try lock.saveSelection(#require(lock.selection))
        #expect(!lock.needsApps)
    }

    @Test func theReportSaysWhyItIsOpen() {
        let report = { (minute: Double) in DeviceLockReport(lock, permitted: true, clock: Self.at(minute)) }
        lock.reconcile(clock: Self.at(0))
        #expect(report(0).state == .locked)
        lock.update(unlockedUntil: Self.at(20).wall, clock: Self.at(0))
        #expect(report(5).state == .open && report(5).openSeconds == 900 && report(5).byParent == nil)
        #expect(report(6).isOldNews(after: report(5), seconds: 60))
        lock.openForParent(clock: Self.at(6))
        #expect(report(6).openSeconds == 1800 && report(6).byParent == true)
        #expect(!report(6).isOldNews(after: report(5), seconds: 60))
        #expect(DeviceLockReport(lock, permitted: false, clock: Self.at(6)).state == .noPermission)
    }
}

/// What reaches the server.
@MainActor
@Suite(.serialized)
struct LockReportTests {
    actor Heard { var reports: [DeviceLockReport] = []; func add(_ report: DeviceLockReport) { reports.append(report) } }
    struct API: OpenCozyAPI {
        let heard: Heard
        var fails = false
        func device() async throws -> DeviceInfo { try await FixtureAPI().device() }
        func screenTime(childId: String) async throws -> (ScreenTime, receivedAt: Date) { try await FixtureAPI().screenTime(childId: childId) }
        func reportLock(_ report: DeviceLockReport) async throws {
            await heard.add(report)
            if fails { throw APIError.notConfigured }
        }
    }

    @Test func aMissingPermissionIsHeardOnceAlthoughNothingElseIsSynced() async throws {
        let heard = Heard(), lock = try StandInSystem().lock()
        let model = AppModel(preview: API(heard: heard), lock: lock, authorization: .denied)
        model.permissionDelay = .zero
        await model.refresh()
        await model.refresh()
        #expect(await heard.reports.map(\.state) == [.noPermission])
        #expect(lock.needsApps)
        #expect(model.lastSync == nil)
    }

    /// A device that was off was open for nobody, so at most the time since its last start counts.
    @Test(arguments: [(86_400.0, 3600), (600.0, 600)])
    func aLateLockIsKeptUntilItWasHeard(runningFor uptime: TimeInterval, late seconds: Int) async throws {
        let heard = Heard(), lock = try StandInSystem().lock()
        let clock = { ClockReading(wall: .now, monotonic: uptime, bootSession: "boot-a", timeZone: "UTC") }
        lock.store.openUntil = Date.now.addingTimeInterval(-3600)
        let offline = AppModel(preview: API(heard: heard, fails: true), lock: lock)
        offline.clockNow = clock
        await offline.refresh()
        #expect(lock.store.lateLock != nil)
        let model = AppModel(preview: API(heard: heard), lock: lock)
        model.clockNow = clock
        await model.refresh()
        #expect(lock.store.lateLock == nil)
        let late = try #require(await heard.reports.compactMap(\.late).first)
        #expect(await heard.reports.compactMap(\.late).count == 2)
        #expect(abs(late.overSecondsAgo - late.lockedSecondsAgo - seconds) <= 2)
        #expect(!model.syncFailed)
    }

    /// The notification extension says that it locked, and iOS may not have let it. The app finds out.
    @Test(arguments: [true, false])
    func aTryToLockIsHeardAsLateOnlyIfItFailed(works: Bool) async throws {
        let heard = Heard(), system = StandInSystem(), lock = try system.lock()
        system.shield.refuses = !works
        lock.store.openUntil = Date.now.addingTimeInterval(-3600)
        for _ in 1...2 { lock.heard(over: Date.now.addingTimeInterval(-3600)) }
        #expect(lock.store.openUntil == nil && lock.store.lockNotes.map(\.did) == [.tried])
        system.shield.refuses = false
        let model = AppModel(preview: API(heard: heard), lock: lock)
        model.clockNow = { ClockReading(wall: .now, monotonic: 86_400, bootSession: "boot-a", timeZone: "UTC") }
        await model.refresh()
        #expect(await heard.reports.compactMap(\.late).count == (works ? 0 : 1))
        #expect(lock.store.lockNotes.dropLast().last?.did == (works ? .alreadyLocked : .locked), "the app's first line tells which")
    }
}
