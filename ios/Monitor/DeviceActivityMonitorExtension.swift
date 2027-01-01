import DeviceActivity
import Foundation

/// Re-applies the shield when an unlock window ends.
///
/// Every callback re-derives the shield from the stored window instead of trusting
/// which callback fired, so a stale or duplicate callback can't unlock anything. An
/// end callback either shields or, if time genuinely remains (minute rounding, a
/// clock or time-zone quirk, a window longer than one schedule), arms a new schedule
/// for the remainder. It never leaves the shield off with nothing scheduled. All of it is
/// in `ScreenTimeLock.called`, where tests reach it.
final class DeviceActivityMonitorExtension: DeviceActivityMonitor {
    private let lock = ScreenTimeLock()

    override func intervalDidStart(for activity: DeviceActivityName) {
        super.intervalDidStart(for: activity)
        lock.called(.start, for: activity)
    }

    /// Fires at the real end of a window shorter than Apple's 15-minute minimum interval
    /// (see `MonitorPlan`).
    override func intervalWillEndWarning(for activity: DeviceActivityName) {
        super.intervalWillEndWarning(for: activity)
        lock.called(.warning, for: activity)
    }

    override func intervalDidEnd(for activity: DeviceActivityName) {
        super.intervalDidEnd(for: activity)
        lock.called(.end, for: activity)
    }

    /// The chosen apps are being used: `MonitorPlan.useSteps`.
    override func eventDidReachThreshold(_ event: DeviceActivityEvent.Name, activity: DeviceActivityName) {
        super.eventDidReachThreshold(event, activity: activity)
        lock.called(.use, for: activity)
    }
}
