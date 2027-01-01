import DeviceActivity
import Foundation
import Testing
@testable import OpenCozy

/// The ways to lock again when iOS forgets the end of a window: calls while the apps are used, and a notification. None of
/// them may open anything, or change what is right.
struct LockAgainTests {
    private static let start = ClockReading(wall: Date(timeIntervalSince1970: 1_800_000_000), monotonic: 5_000, bootSession: "boot-a", timeZone: "UTC")
    private static func at(_ minutes: Double) -> ClockReading { start.advanced(by: minutes * 60) }
    private static func until(_ minutes: Double) -> ScreenTimeLock.Outcome { .unlocked(until: at(minutes).wall) }
    /// This device's clock is two minutes ahead of the server's.
    private static func server(_ minutes: Double) -> Date { at(minutes - 2).wall }

    private let system = StandInSystem()
    private let lock: ScreenTimeLock
    private var store: SharedStore { lock.store }

    init() throws { lock = try system.lock() }

    /// The child has time from minute 0.
    private func open(for minutes: Double) {
        #expect(lock.update(unlockedUntil: Self.at(minutes).wall, said: Self.server(0), clock: Self.at(0)) == Self.until(minutes))
    }

    // MARK: Use of the apps

    /// A minute, half an hour, a day.
    @Test(arguments: [(1.0, 1), (30.0, 2), (1440.0, 76)])
    func aStepOfUseIsNeverFarAfterTheWindow(window: Double, step: Int) throws {
        let steps = MonitorPlan.useSteps(window: window * 60)
        #expect(steps == (1...20).map { $0 * step })
        // However much of the window was used, the next one is a step away at most.
        #expect(Double(try #require(steps.last)) >= window + Double(step))
    }

    @Test func useIsWatchedBesideTheOtherSchedulesAndSetOnce() {
        open(for: 30)
        #expect(system.end(of: .play) == Self.at(30 + 24 * 60).wall)
        #expect(system.steps[.play] == MonitorPlan.useSteps(window: 30 * 60))
        #expect(system.steps[.grant] == [] && system.activities.count <= 20)
        let started = system.started
        lock.reconcile(clock: Self.at(1))
        lock.called(.use, for: .play, clock: Self.at(2))
        #expect(system.started == started)
        // More time: the steps reach past the new end.
        lock.update(unlockedUntil: Self.at(90).wall, said: Self.server(3), clock: Self.at(3))
        #expect(system.end(of: .play) == Self.at(90 + 24 * 60).wall)
        #expect(system.steps[.play] == MonitorPlan.useSteps(window: 87 * 60))
        lock.lockNow()
        #expect(!system.activities.contains(.play))
    }

    @Test func refusedEverythingElseGoesOn() {
        system.refused = [.play]
        open(for: 30)
        #expect(system.end(of: .grant) == Self.at(30).wall && system.end(of: .backstop) == Self.at(31).wall)
        #expect(lock.called(.end, for: .grant, clock: Self.at(30)) == .shielded)
    }

    nonisolated static let calls: [ScreenTimeLock.Call] = [.use, .start, .warning, .end]

    /// iOS 26 and 27 sometimes call seconds after the schedule was set, or late, or twice.
    @Test(arguments: calls)
    func aCallChangesNothingWhileTimeRunsAndLocksWhenItIsOver(call: ScreenTimeLock.Call) {
        open(for: 30)
        let (started, window) = (system.started, store.unlockState)
        for minute in [0.05, 0.1, 15, 29.5] {
            #expect(lock.called(call, for: .play, clock: Self.at(minute)) == Self.until(30))
        }
        #expect(system.started == started && store.unlockState == window)
        // Nothing else has called at the end.
        #expect(lock.called(call, for: .play, clock: Self.at(32)) == .shielded)
        #expect(store.openUntil == nil && store.lockNotes.first?.did == .locked)
        #expect(lock.called(call, for: .play, clock: Self.at(33)) == .shielded)
        #expect(system.started == started, "it never sets a schedule")
    }

    @Test(arguments: calls)
    func aCallLeavesAParentsThirtyMinutesAndOpensNothing(call: ScreenTimeLock.Call) {
        #expect(lock.called(call, for: .play, clock: Self.at(0)) == .shielded)
        lock.openForParent(clock: Self.at(0))
        #expect(lock.called(call, for: .play, clock: Self.at(20)) == Self.until(30))
        lock.closeForParent(clock: Self.at(21))
        #expect(lock.called(call, for: .play, clock: Self.at(22)) == .shielded)
    }

    /// The one from the window before still runs when the next is armed, and ends just then.
    @Test(arguments: calls)
    func aCallForUseDoesNotOpenWhatWaitsForIOS(call: ScreenTimeLock.Call) {
        system.calls = false
        #expect(lock.update(unlockedUntil: Self.at(60).wall, said: Self.server(0), clock: Self.at(0)) == .shielded)
        #expect(lock.called(call, for: .play, clock: Self.at(0.1)) == .shielded)
        #expect(lock.reconcile(clock: Self.at(0.2)) == .shielded, "the app looks again")
        #expect(store.openUntil == nil && lock.waitsForMonitor(clock: Self.at(0.2)))
        #expect(lock.called(.start, for: .grant, clock: Self.at(0.3)) == Self.until(60))
    }

    // MARK: The notification

    @Test func aNoticeLocksTheWindowFromBeforeIt() {
        open(for: 60)
        #expect(lock.heard(over: Self.server(10), clock: Self.at(10)) == .shielded)
        #expect(store.openUntil == nil && lock.childsTime(clock: Self.at(10)) == nil)
        // An answer from before, which the app is only now storing, and a call for the old schedule.
        #expect(lock.update(unlockedUntil: Self.at(60).wall, said: Self.server(9), clock: Self.at(10.1)) == .shielded)
        #expect(lock.called(.start, for: .grant, clock: Self.at(11)) == .shielded)
    }

    /// Setting the clock locks by itself. Setting it right again must not bring back what was over in the meantime.
    @Test func aNoticeCountsAlsoWhileTheClockIsSetBack() {
        open(for: 60)
        var back = Self.at(10)
        back.wall.addTimeInterval(-3600)
        #expect(lock.heard(over: Self.server(10), clock: back) == .shielded)
        #expect(lock.reconcile(clock: Self.at(11)) == .shielded)
    }

    @Test func aNoticeLeavesTimeThatWasGivenSince() {
        open(for: 60)
        lock.heard(over: Self.server(10), clock: Self.at(10))
        #expect(lock.update(unlockedUntil: Self.at(50).wall, said: Self.server(11), clock: Self.at(11)) == Self.until(50))
        let started = system.started
        // The same again, an older one, and one that names a time to come.
        for over in [10.0, 5] { #expect(lock.heard(over: Self.server(over), clock: Self.at(12)) == Self.until(50)) }
        #expect(system.started == started)
        #expect(lock.heard(over: Self.server(900), clock: Self.at(13)) == .shielded)
        #expect(lock.update(unlockedUntil: Self.at(50).wall, said: Self.server(15), clock: Self.at(15)) == Self.until(50))
        #expect(lock.heard(over: Self.server(50), clock: Self.at(50.1)) == .shielded, "the natural end, which nothing else has called for")
    }

    @Test func aNoticeLeavesAParentsThirtyMinutes() {
        open(for: 60)
        lock.openForParent(clock: Self.at(40))
        #expect(lock.heard(over: Self.server(45), clock: Self.at(45)) == Self.until(70))
        #expect(lock.openedByParent(clock: Self.at(45)) == Self.at(70).wall)
        #expect(lock.called(.end, for: .grant, clock: Self.at(70)) == .shielded)
    }

    @Test func aNoticeOfTheEndLeavesTheMinuteThatWasJustPressed() {
        open(for: 20)
        lock.called(.end, for: .grant, clock: Self.at(20))
        #expect(lock.useOneMoreMinute(clock: Self.at(20.05)) == Self.until(21.05))
        #expect(lock.heard(over: Self.server(20), clock: Self.at(20.1)) == Self.until(21.05))
        #expect(lock.called(.use, for: .play, clock: Self.at(21.1)) == .shielded)
    }

    /// It waits for iOS to call the monitor. A notification isn't that call.
    @Test func aNoticeOpensNothing() {
        system.calls = false
        lock.update(unlockedUntil: Self.at(60).wall, said: Self.server(0), clock: Self.at(0))
        #expect(lock.heard(over: Self.server(-5), clock: Self.at(1)) == .shielded)
        lock.monitorCalled()
        #expect(lock.heard(over: Self.server(-5), clock: Self.at(1)) == .shielded)
        #expect(lock.called(.start, for: .grant, clock: Self.at(1)) == Self.until(60))
    }

    /// iOS didn't let it. So the device is open, but may not count as open: new time waits for a call, as always.
    @Test func aNoticeThatCouldNotLockGivesNothingAway() {
        open(for: 10)
        (system.shield.refuses, system.calls) = (true, false)
        #expect(lock.heard(over: Self.server(10), clock: Self.at(10)) == .shielded)
        #expect(!system.shield.isUp && store.openUntil == nil && store.lockNotes.first?.did == .tried)
        system.shield.refuses = false
        store.unlockState = UnlockState(unlockedUntil: Self.at(60).wall, synced: Self.at(12), said: Self.server(12))
        lock.checkTriedLock(clock: Self.at(12))
        #expect(lock.reconcile(clock: Self.at(12)) == .shielded && system.shield.isUp)
        #expect(lock.called(.start, for: .grant, clock: Self.at(12.1)) == Self.until(60) && !system.shield.isUp)
    }

    /// The monitor locks for sure, so there is nothing left to find out.
    @Test func theMonitorSettlesWhatANoticeOnlyTried() {
        open(for: 10)
        system.shield.refuses = true
        lock.heard(over: Self.server(10), clock: Self.at(10))
        system.shield.refuses = false
        #expect(lock.called(.end, for: .backstop, clock: Self.at(16)) == .shielded && system.shield.isUp)
        #expect(store.triedLock == nil && store.lockNotes.first?.did == .locked)
    }

    @Test func timeThatBeginsWhileANoticeLocksOpensAtTheNextLook() {
        open(for: 10)
        system.shield.between = { [lock] in lock.update(unlockedUntil: Self.at(40).wall, said: Self.server(10.1), clock: Self.at(10.1)) }
        #expect(lock.heard(over: Self.server(10), clock: Self.at(10.1)) == .shielded)
        #expect(system.shield.isUp && store.lockNotes.allSatisfy { $0.by == .app }, "it doesn't say that it locked anything")
        lock.checkTriedLock(clock: Self.at(10.2))
        #expect(lock.reconcile(clock: Self.at(10.2)) == Self.until(40) && !system.shield.isUp)
    }

    /// It comes after the app has looked and before it opens.
    @Test func aNoticeWhileTheAppOpensLocks() {
        system.between = { [lock] in lock.heard(over: Self.server(0.5), clock: Self.at(0)) }
        #expect(lock.update(unlockedUntil: Self.at(60).wall, said: Self.server(0), clock: Self.at(0)) == .shielded)
        #expect(system.shield.isUp && store.openUntil == nil && store.timeOver != nil)
    }

    @Test func withoutChosenAppsANoticeDoesNothing() {
        store.selectionData = nil
        #expect(lock.heard(over: Self.server(0), clock: Self.at(0)) == nil)
        #expect(store.timeOver == nil && store.lockNotes.isEmpty)
    }

    @Test func onlyANoticeThatTimeIsOverNamesAnEnd() {
        #expect(Notice.over(in: ["aps": [:], "opencozy": ["type": "sync", "over": 1_800_000_000]]) == Self.at(0).wall)
        #expect(Notice.over(in: ["opencozy": ["type": "approval.pending", "itemId": NoticeTests.item]]) == nil)
    }
}
