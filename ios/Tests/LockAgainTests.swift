import DeviceActivity
import Foundation
import Testing
@testable import OpenCozy

/// The ways to lock again when iOS forgets the end of a window: calls while the apps are used. None of
/// them may open anything, or change what is right.
struct LockAgainTests {
    private static let start = ClockReading(wall: Date(timeIntervalSince1970: 1_800_000_000), monotonic: 5_000, bootSession: "boot-a", timeZone: "UTC")
    private static func at(_ minutes: Double) -> ClockReading { start.advanced(by: minutes * 60) }
    private static func until(_ minutes: Double) -> ScreenTimeLock.Outcome { .unlocked(until: at(minutes).wall) }

    private let system = StandInSystem()
    private let lock: ScreenTimeLock
    private var store: SharedStore { lock.store }

    init() throws { lock = try system.lock() }

    /// The child has time from minute 0.
    private func open(for minutes: Double) {
        #expect(lock.update(unlockedUntil: Self.at(minutes).wall, clock: Self.at(0)) == Self.until(minutes))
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
        lock.update(unlockedUntil: Self.at(90).wall, clock: Self.at(3))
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

    nonisolated static let calls: [ScreenTimeLock.Call] = [.use, .start, .end]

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
        #expect(store.openUntil == nil)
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
}
