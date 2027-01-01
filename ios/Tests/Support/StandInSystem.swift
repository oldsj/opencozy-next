import DeviceActivity
import FamilyControls
import Foundation
import ManagedSettings
@testable import OpenCozy

/// Stands in for the system's schedules: keeps them, or refuses the next ones.
final class StandInSystem: LockSchedules {
    var schedules: [DeviceActivityName: DeviceActivitySchedule] = [:]
    var refuses = 0
    /// Refuses these, however often.
    var refused: Set<DeviceActivityName> = []
    /// Every schedule that was set, in order, and the minutes of use that the last one of each name has.
    private(set) var started: [DeviceActivityName] = []
    private(set) var steps: [DeviceActivityName: [Int]] = [:]
    /// Calls the monitor when a schedule starts, as iOS does. Without it, schedules are accepted and nothing comes.
    var calls = true
    private var made: ScreenTimeLock?
    struct Refused: Error {}

    var activities: [DeviceActivityName] { Array(schedules.keys) }
    func schedule(for activity: DeviceActivityName) -> DeviceActivitySchedule? { schedules[activity] }
    func startMonitoring(_ activity: DeviceActivityName, during schedule: DeviceActivitySchedule,
                         events: [DeviceActivityEvent.Name: DeviceActivityEvent]) throws {
        if refuses > 0 { refuses -= 1; throw Refused() }
        if refused.contains(activity) { throw Refused() }
        schedules[activity] = schedule
        started.append(activity)
        steps[activity] = events.values.map { ($0.threshold.hour ?? 0) * 60 + ($0.threshold.minute ?? 0) }.sorted()
        if calls, activity != .play { made?.monitorCalled() }
    }
    func stopMonitoring(_ activities: [DeviceActivityName]) { activities.forEach { schedules[$0] = nil } }

    func end(of activity: DeviceActivityName) -> Date? { schedules[activity].flatMap { Calendar.current.date(from: $0.intervalEnd) } }

    /// The real lock on these schedules, with one category chosen. Its token is made up.
    func lock() throws -> ScreenTimeLock {
        let lock = ScreenTimeLock(store: SharedStore(suiteName: "opencozy.tests.\(UUID().uuidString)"), schedules: { self })
        var chosen = FamilyActivitySelection()
        chosen.categoryTokens = [try JSONDecoder().decode(ActivityCategoryToken.self, from: Data(#"{"data":"Z2FtZXM="}"#.utf8))]
        try lock.saveSelection(chosen)
        made = lock
        return lock
    }
}
