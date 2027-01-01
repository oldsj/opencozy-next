import DeviceActivity
import FamilyControls
import Foundation
import ManagedSettings

extension ManagedSettingsStore.Name {
    /// One named store, shared by the app and the monitor extension.
    static var openCozy: Self { Self("org.opencozy.screen-time") }
    /// The web filter (blocked websites in every browser), kept apart from the
    /// shield so neither ever clears the other.
    static var webFilter: Self { Self("org.opencozy.web-filter") }
}

extension DeviceActivityName {
    /// The activity that ends the current unlock window.
    static var grant: Self { Self("org.opencozy.grant") }
    /// A second, independent schedule ending a minute after the window, so one
    /// lost callback can't leave the shield off (see `ScreenTimeLock.ensureMonitoring`).
    static var backstop: Self { Self("org.opencozy.backstop") }
    /// Calls the monitor while the chosen apps are used, also after the window (`MonitorPlan.useSteps`): for when
    /// iOS forgets both ends, and the apps would stay open until the next round. It outlives its window by a day, so
    /// a call for it says nothing about the schedule of the next one.
    static var play: Self { Self("org.opencozy.play") }
    /// Hourly rounds: they lock when every callback of a window was lost, for example because the device was
    /// off or restarting at its end. Apple's callbacks do get lost, and nothing else runs while the app is closed.
    static var rounds: [Self] { MonitorPlan.roundHours.map { Self("org.opencozy.round.\($0)") } }
    /// Setup self-test: proves the monitor extension runs and shares the App Group.
    static var selfTest: Self { Self("org.opencozy.self-test") }
}

/// What the lock needs of `DeviceActivityCenter`. Tests have one of their own.
protocol LockSchedules {
    var activities: [DeviceActivityName] { get }
    func schedule(for activity: DeviceActivityName) -> DeviceActivitySchedule?
    func startMonitoring(_ activity: DeviceActivityName, during schedule: DeviceActivitySchedule,
                         events: [DeviceActivityEvent.Name: DeviceActivityEvent]) throws
    func stopMonitoring(_ activities: [DeviceActivityName])
}

extension DeviceActivityCenter: LockSchedules {}

/// What a reconcile should do, decided from stored state and clocks alone.
public enum LockDecision: Equatable, Sendable {
    /// Apply the shield.
    case shield
    /// Keep (or arm, if missing) the schedule for the window, then lift the shield.
    case keepArmed(lockAt: Date)
    /// Arm a new schedule for the remaining window, then lift the shield.
    case rearm(lockAt: Date)
    /// Time remains: change nothing (an interval starting is no reason to arm).
    case unchanged

    /// Who is reconciling.
    public enum Context: Equatable, Sendable {
        /// The app, or the shield-action extension.
        case ordinary
        /// `intervalDidStart` in the extension, an hourly round, and use of the apps. It shields an expired window but
        /// never arms: arming from here raced the app, which records the schedule as it arms it.
        case intervalStart
        /// `intervalWillEndWarning` / `intervalDidEnd` in the extension.
        case intervalEnd
        /// The notification extension. It shields an expired window, and never arms or opens.
        case notice
    }

    /// An end callback with this little left shields outright, so minute rounding
    /// inside the system can't make the extension re-arm in a loop.
    public static let earlyLockMargin: TimeInterval = 120
    /// An end callback this soon after arming comes from the schedule that arming
    /// just replaced, not from the new one.
    public static let supersededCallbackWindow: TimeInterval = 10

    /// The window left: the server's, "one more minute" (`bonus`) or what a parent opened behind the
    /// PIN (`parent`), whichever ends last.
    public static func remaining(state: UnlockState?, bonus: UnlockState?, parent: UnlockState? = nil, clock: ClockReading) -> TimeInterval? {
        [state, bonus, parent].compactMap { UnlockPolicy.remaining($0, clock: clock) }.max()
    }

    public static func decide(state: UnlockState?, bonus: UnlockState? = nil, parent: UnlockState? = nil, clock: ClockReading,
                              context: Context, armedAtMonotonic: TimeInterval?) -> LockDecision {
        guard let remaining = remaining(state: state, bonus: bonus, parent: parent, clock: clock) else { return .shield }
        let lockAt = clock.wall.addingTimeInterval(remaining)
        switch context {
        case .ordinary: return .keepArmed(lockAt: lockAt)
        case .intervalStart, .notice: return .unchanged
        case .intervalEnd: break
        }
        // Arming overwrites the previous schedule, whose end may fire at once. That
        // callback says nothing about this window, even a short one ("one more
        // minute"). A genuine end of the new schedule has almost nothing left.
        if let armed = armedAtMonotonic, (0...supersededCallbackWindow).contains(clock.monotonic - armed),
           remaining > 2 * supersededCallbackWindow {
            return .keepArmed(lockAt: lockAt)
        }
        // A genuine end callback: the interval was sized to the window, so lock unless
        // time genuinely remains, in which case re-arm. Never leave the shield off
        // without a live schedule.
        if remaining <= earlyLockMargin { return .shield }
        return .rearm(lockAt: lockAt)
    }
}

/// "One more minute": after a real window ends and the shield comes back, the child
/// may lift it for 60 seconds once, from the shield itself and offline. Using it
/// doesn't make it available again: only the end of another server window does.
public enum OneMoreMinute {
    public static let duration: TimeInterval = 60

    /// Not before the first server window has ended here.
    public static func isAvailable(store: SharedStore, clock: ClockReading = .now()) -> Bool {
        store.lockEpoch > 0 && store.oneMoreMinuteEpoch != store.lockEpoch && UnlockPolicy.remaining(store.oneMoreMinute, clock: clock) == nil
    }

    /// A server window lifted the shield.
    public static func serverWindowOpened(store: SharedStore) {
        if !store.serverWindowSeen { store.serverWindowSeen = true }
    }

    /// The shield is (re)applied. After a server window that is a fresh lock.
    public static func shielded(store: SharedStore) {
        guard store.serverWindowSeen else { return }
        store.lockEpoch += 1
        store.serverWindowSeen = false
    }

    /// Another child's device now, or nobody's: the windows before weren't theirs.
    public static func startOver(store: SharedStore) {
        store.serverWindowSeen = false
        store.lockEpoch = 0
        store.oneMoreMinuteEpoch = nil
    }

    /// Marks it used for this lock and starts the minute.
    public static func start(store: SharedStore, clock: ClockReading) {
        store.oneMoreMinuteEpoch = store.lockEpoch
        store.oneMoreMinute = UnlockState(unlockedUntil: clock.wall.addingTimeInterval(duration), synced: clock)
        store.enqueue(ScreenTimeEvent(id: UUID().uuidString.lowercased(), kind: .oneMoreMinute, at: clock))
    }
}

/// "Open for 30 minutes": a parent beside the device lifts the shield behind the PIN, without a
/// server. It stands beside the server's window and "one more minute" and changes neither. Like
/// them it's over after a restart or a change of the clock (`UnlockPolicy.remaining`).
public enum OpenedByParent {
    public static let duration: TimeInterval = 30 * 60

    /// 30 minutes from now, whatever is left of the ones before.
    public static func start(store: SharedStore, clock: ClockReading) {
        store.openedByParent = UnlockState(unlockedUntil: clock.wall.addingTimeInterval(duration), synced: clock)
    }

    /// What is over stays over, also when a changed clock is put right again.
    public static func dropIfOver(store: SharedStore, clock: ClockReading) {
        if let opened = store.openedByParent, !UnlockPolicy.isUnlocked(opened, clock: clock) { store.openedByParent = nil }
    }
}

/// Applies or lifts the shield and keeps the DeviceActivity schedule in step with
/// the stored unlock window. Used by the app, the DeviceActivityMonitor extension, the shield's button and the
/// notification extension, which may all be here at once.
public struct ScreenTimeLock {
    public enum Outcome: Equatable, Sendable {
        case shielded
        case unlocked(until: Date)
        case noSelection
    }

    public let store: SharedStore
    private let schedules: () -> any LockSchedules
    private let shields: any LockShield
    private let settings = ManagedSettingsStore(named: .openCozy)
    private let webFilter = ManagedSettingsStore(named: .webFilter)

    public init(store: SharedStore = SharedStore()) {
        self.init(store: store, schedules: { DeviceActivityCenter() }, shields: SystemShield(store: store))
    }

    init(store: SharedStore, schedules: @escaping () -> any LockSchedules, shields: any LockShield) {
        self.store = store
        self.schedules = schedules
        self.shields = shields
    }

    /// Whether the App Group container is reachable. If not, nothing can be shared
    /// with the monitor extension and setup must not continue.
    public var isSharedStorageAvailable: Bool { store.isAvailable }

    public var selection: FamilyActivitySelection? {
        guard let data = store.selectionData else { return nil }
        return try? JSONDecoder().decode(FamilyActivitySelection.self, from: data)
    }

    /// Never shielded: the parent's always-allowed apps plus communication apps the
    /// shield extension recognised (`CommunicationApps`).
    public var alwaysAllowed: Set<ApplicationToken> {
        func tokens(_ data: Data?) -> Set<ApplicationToken> {
            data.flatMap { try? JSONDecoder().decode(Set<ApplicationToken>.self, from: $0) } ?? []
        }
        return tokens(store.alwaysAllowedData).union(tokens(store.detectedCommunicationData))
    }

    /// The parent's always-allowed list, for the picker.
    public var alwaysAllowedSelection: FamilyActivitySelection {
        var selection = FamilyActivitySelection()
        selection.applicationTokens = store.alwaysAllowedData.flatMap { try? JSONDecoder().decode(Set<ApplicationToken>.self, from: $0) } ?? []
        return selection
    }

    /// Saves the always-allowed apps (only apps count; categories and websites in
    /// that picker are ignored) and re-applies the shield without them.
    public func saveAlwaysAllowed(_ selection: FamilyActivitySelection) throws {
        guard store.isAvailable else { throw SelectionError.sharedStorageUnavailable }
        guard selection.applicationTokens.count <= ShieldPlan<ApplicationToken, ActivityCategoryToken>.limit else { throw SelectionError.tooManyAllowed }
        store.alwaysAllowedData = try JSONEncoder().encode(selection.applicationTokens)
        if shields.isUp, let current = self.selection {
            shield(current)
        }
    }

    /// Called by the shield-configuration extension when the system asks it to
    /// cover a communication app: remember the token and lift that app's shield now.
    public func exemptCommunicationApp(_ token: ApplicationToken) {
        var detected = store.detectedCommunicationData.flatMap { try? JSONDecoder().decode(Set<ApplicationToken>.self, from: $0) } ?? []
        if detected.insert(token).inserted { store.detectedCommunicationData = try? JSONEncoder().encode(detected) }
        SystemShield(store: store).exempt(token)
    }

    public enum SelectionError: LocalizedError, Equatable {
        case sharedStorageUnavailable
        case empty
        case tooManyAllowed

        public var errorDescription: String? {
            switch self {
            case .sharedStorageUnavailable:
                "The App Group isn't available, so the lock can't be shared with the monitor extension. Check the App Groups capability on the app and the monitor."
            case .empty:
                "Choose at least one app or category. Websites aren't locked. To stop locking, remove \(AppName.text)'s Screen Time access instead."
            case .tooManyAllowed:
                "At most 50 apps can always be allowed. Nothing was changed."
            }
        }
    }

    /// Saves a non-empty selection. An empty one is refused: it would leave nothing to
    /// shield, and it must not be a way past the lock.
    public func saveSelection(_ selection: FamilyActivitySelection) throws {
        guard store.isAvailable else { throw SelectionError.sharedStorageUnavailable }
        guard !selection.isEmpty else { throw SelectionError.empty }
        store.selectionData = try JSONEncoder().encode(selection)
        store.tokensVoid = false
        // It watches the apps from before. The next reconcile sets it anew.
        let center = schedules()
        if center.activities.contains(.play) { center.stopMonitoring([.play]) }
    }

    /// Whether a parent has to choose the apps on this device before anything is locked for sure: none are
    /// chosen, what was stored can't be read, or the permission was gone since.
    public var needsApps: Bool { selection?.isEmpty ?? true || store.tokensVoid }

    /// The Screen Time permission is gone, and with it every shield.
    public func permissionLost() {
        if store.selectionData != nil, !store.tokensVoid { store.tokensVoid = true }
    }

    /// Since when this device has been open without time, if nothing has locked it yet. Not counted: the
    /// time before a restart, when it may have been off, and a few minutes, which a callback may take.
    public func openTooLongSince(clock: ClockReading = .now()) -> Date? {
        guard let openUntil = store.openUntil,
              LockDecision.remaining(state: store.unlockState, bonus: store.oneMoreMinute, parent: store.openedByParent, clock: clock) == nil
        else { return nil }
        let since = max(openUntil, clock.wall.addingTimeInterval(-clock.monotonic))
        return clock.wall.timeIntervalSince(since) >= Self.lateMargin ? since : nil
    }

    static let lateMargin: TimeInterval = 5 * 60

    /// Whether the notification extension's try to lock has worked. For the app, before it looks at anything else. If
    /// nothing is shielded, all goes on as if there had been no try: the device is still open, perhaps since too long.
    public func checkTriedLock(clock: ClockReading = .now()) {
        guard let until = store.triedLock, let selection, !selection.isEmpty else { return }
        store.triedLock = nil
        // There is time again. It opens like any other, and never because the device counts as open already.
        guard LockDecision.remaining(state: store.unlockState, bonus: store.oneMoreMinute, parent: store.openedByParent, clock: clock) == nil else { return }
        let plan = plan(selection), hasNothingToShield = plan.applications == nil && plan.categories == nil
        store.openUntil = shields.isUp || hasNothingToShield ? nil : store.openUntil ?? until
    }

    /// Re-derives the shield from the stored window. Called on app launch,
    /// foreground, after each server sync, from every monitor callback and from the
    /// shield's "One more minute" button.
    ///
    /// The web filter follows the outcome: games are open only while unlocked.
    /// Without a selection it fails closed (portals and games blocked).
    @discardableResult
    public func reconcile(clock: ClockReading = .now(), context: LockDecision.Context = .ordinary,
                          by caller: LockNote.Caller = .app, call: Call? = nil) -> Outcome {
        let wasOpen = store.openUntil != nil, wasTried = store.triedLock != nil
        var outcome = reconcileShield(clock: clock, context: context)
        if case .unlocked = outcome {
            if context != .notice { applyWebFilter(windowOpen: true) }
            // Another process may have locked it in the meantime.
            if store.openUntil == nil { outcome = .shielded }
        }
        let isOpen = if case .unlocked = outcome { true } else { false }
        if !isOpen { applyWebFilter(windowOpen: false) }
        if outcome != .noSelection, let did = did(isOpen: isOpen, wasOpen: wasOpen, wasTried: wasTried, clock: clock, context: context) {
            store.add(LockNote(at: clock.wall, by: caller, call: call, did: did))
        }
        return outcome
    }

    /// For the record. Nil if there is nothing to say.
    private func did(isOpen: Bool, wasOpen: Bool, wasTried: Bool, clock: ClockReading, context: LockDecision.Context) -> LockNote.Did? {
        if isOpen { return wasOpen ? .leftOpen : .opened }
        guard context == .notice else { return wasOpen || wasTried ? .locked : .alreadyLocked }
        // Time that began in this very moment. If this has shielded it, the app or the monitor lifts that at its next look.
        if LockDecision.remaining(state: store.unlockState, bonus: store.oneMoreMinute, parent: store.openedByParent, clock: clock) != nil { return nil }
        // Nobody can tell yet whether this has locked. The same try again is no news.
        guard store.triedLock != nil else { return .alreadyLocked }
        return wasOpen ? .tried : nil
    }

    /// Blocks the household's websites in every browser (WebKit, so Safari and
    /// Chrome alike): game portals always, games unless the window is open.
    private func applyWebFilter(windowOpen: Bool) {
        let plan = WebFilterPlan.plan(store.webFilterLists, windowOpen: windowOpen)
        let policy: WebContentSettings.FilterPolicy? = plan.domains.isEmpty ? nil : .specific(Set(plan.domains.map { WebDomain(domain: $0) }))
        if webFilter.webContent.blockedByFilter != policy { webFilter.webContent.blockedByFilter = policy }
    }

    /// Whether the date and time can't be set by hand: as long as apps are chosen, because the schedules
    /// that bring the shield back follow the wall clock. Turned back while nothing of ours runs, they
    /// would come late. Not only while time runs: a clock that was wrong before would jump just then.
    /// Nil when it can't be told whether apps are chosen.
    var needsAutomaticClock: Bool? {
        guard store.isAvailable else { return nil }
        guard store.selectionData != nil else { return false }
        return selection.map { !$0.isEmpty }
    }

    private func applyClockRule(context: LockDecision.Context) {
        // Only the app takes the rule away. The monitor can run before the first unlock after a
        // restart, when nothing stored can be read.
        guard let needed = needsAutomaticClock, needed || context == .ordinary else { return }
        let rule: Bool? = needed ? true : nil
        if settings.dateAndTime.requireAutomaticDateAndTime != rule { settings.dateAndTime.requireAutomaticDateAndTime = rule }
    }

    private func reconcileShield(clock: ClockReading, context: LockDecision.Context) -> Outcome {
        applyClockRule(context: context)
        // A missing or unreadable selection never clears anything: existing shields
        // stay as they are. (That covers a misconfigured App Group in the extension,
        // or a selection format change after an OS update.)
        guard let selection, !selection.isEmpty else { return .noSelection }

        // Not in the monitor: its callback can run just while the app stores new ones.
        if context == .ordinary {
            OpenedByParent.dropIfOver(store: store, clock: clock)
            keepRounds()
        }

        let state = store.unlockState
        let decision = LockDecision.decide(state: state, bonus: store.oneMoreMinute, parent: store.openedByParent, clock: clock,
                                           context: context, armedAtMonotonic: store.armedAtMonotonic)
        switch decision {
        case .shield:
            shieldAfterWindow(selection, isTry: context == .notice)
            return .shielded
        case .unchanged:
            let left = LockDecision.remaining(state: state, bonus: store.oneMoreMinute, parent: store.openedByParent, clock: clock)
            let lockAt = clock.wall.addingTimeInterval(left ?? 0)
            if store.openUntil != nil { return .unlocked(until: lockAt) }
            return context == .notice ? .shielded : openAsCalled(until: lockAt, selection, clock: clock)
        case .keepArmed(let lockAt), .rearm(let lockAt):
            // The end of a schedule that the app has just replaced. Nothing is open, and arming is the app's.
            if context == .intervalEnd, store.openUntil == nil { return openAsCalled(until: lockAt, selection, clock: clock) }
            // Only lift the shield while a schedule exists that will put it back. If the
            // system refuses one, forget the window so every process agrees it's locked
            // (fail closed); the next server sync tries again.
            let force = if case .rearm = decision { true } else { false }
            guard ensureMonitoring(lockAt: lockAt, clock: clock, force: force) else {
                // What a parent opened goes first. The child's own time may still have its schedule.
                if store.openedByParent != nil {
                    store.openedByParent = nil
                    return reconcileShield(clock: clock, context: context)
                }
                if let state { store.unlockState = state.ended }
                store.oneMoreMinute = nil
                shieldAfterWindow(selection)
                return .shielded
            }
            // Not from the monitor, which iOS gives little memory. The one from before still holds there.
            if context == .ordinary { watchUse(of: selection, clock: clock) }
            // A schedule that iOS accepts but never calls would leave the apps open. What is open already stays open.
            if store.openUntil == nil, !store.monitorCalled {
                shield(selection)
                store.triedLock = nil
                // Called just now, the monitor may have opened it before this locked it.
                if store.openUntil == nil, !store.monitorCalled { return .shielded }
            }
            return open(until: lockAt, selection, clock: clock)
        }
    }

    /// In the monitor: the app has armed the schedule and waits for this call. It may be closed by now, so it opens here.
    private func openAsCalled(until lockAt: Date, _ selection: FamilyActivitySelection, clock: ClockReading) -> Outcome {
        guard store.monitorCalled, isArmed(lockAt: lockAt, clock: clock) else { return .shielded }
        return open(until: lockAt, selection, clock: clock)
    }

    private func open(until lockAt: Date, _ selection: FamilyActivitySelection, clock: ClockReading) -> Outcome {
        if UnlockPolicy.remaining(store.unlockState, clock: clock) != nil { OneMoreMinute.serverWindowOpened(store: store) }
        store.openUntil = lockAt
        store.triedLock = nil
        shields.lift()
        // The app and its extensions can be here at once. If one of them ended the time meanwhile, it stays locked. The
        // notification extension first writes that it is over and then shields, so either it is seen here or it shields after this.
        guard LockDecision.remaining(state: store.unlockState, bonus: store.oneMoreMinute, parent: store.openedByParent, clock: clock) != nil else {
            shieldAfterWindow(selection)
            return .shielded
        }
        return .unlocked(until: lockAt)
    }

    /// iOS has called the monitor, for anything but `.play`: so it will be there to lock again. The end of an old
    /// `.grant` or `.backstop`, which comes when arming stops them, counts on purpose: it shows that iOS starts our monitor
    /// right then, `isArmed` asks iOS whether it holds the new schedule, and developers report that iOS sometimes
    /// loses the start of a schedule that replaces another, which would lock a child out.
    public func monitorCalled() {
        if !store.monitorCalled { store.monitorCalled = true }
    }

    /// What iOS calls the monitor for.
    public enum Call: String, Codable, Sendable {
        case start, warning, end
        /// The chosen apps were used up to one of the steps of `.play`. It can come right after arming, late, or not at all.
        case use
    }

    /// The monitor was called. Which call it is never decides whether the device locks, only whether a new schedule may be
    /// needed: after the end of one that belongs to a window. Everything else only shields what is over, and opens what
    /// waited for a call. What is said about `.play` isn't such a call: arming a window stops the one from the window
    /// before, iOS then says that it ended, and the new schedule may still be one that iOS never calls.
    @discardableResult
    public func called(_ call: Call, for activity: DeviceActivityName, clock: ClockReading = .now()) -> Outcome? {
        if activity != .play { monitorCalled() }
        if activity == .selfTest {
            if call == .start { answerSelfTest() }
            return nil
        }
        let isRound = DeviceActivityName.rounds.contains(activity)
        let endsWindow = (call == .warning || call == .end) && activity != .play && !isRound
        let caller: LockNote.Caller = switch activity {
        case _ where isRound: .round
        case .backstop: .backstop
        case .play: .use
        default: .window
        }
        return reconcile(clock: clock, context: endsWindow ? .intervalEnd : .intervalStart, by: caller, call: call)
    }

    /// A notification says that the child's time was over at `over`, by the server's clock. Tries to shield whatever is over
    /// now. iOS may not allow that here, and doesn't say so: `checkTriedLock`.
    /// Time that was given since, what a parent opened behind the PIN and "one more minute" run on, and where no apps are
    /// chosen, as on a parent's phone, nothing happens.
    @discardableResult
    public func heard(over: Date, clock: ClockReading = .now()) -> Outcome? {
        guard selection?.isEmpty == false else { return nil }
        // A time far ahead would void what is given later. A minute is for clocks that aren't quite the same.
        let over = min(over, (store.unlockState?.serverTime(at: clock) ?? clock.wall).addingTimeInterval(60))
        if over > store.timeOver ?? .distantPast { store.timeOver = over }
        return reconcile(clock: clock, context: .notice, by: .notice)
    }

    /// How many of the lock's schedules the system still holds: the hourly rounds, and those of a window.
    public var held: (rounds: Int, window: Int) {
        let there = Set(schedules().activities)
        return (there.intersection(DeviceActivityName.rounds).count, there.intersection([.grant, .backstop, .play]).count)
    }

    /// Time runs and its schedule is armed, but iOS hasn't called the monitor yet, so it is still locked.
    /// The schedule starts at once, so that takes a moment. Then the monitor opens it, or the app at its next look.
    public func waitsForMonitor(clock: ClockReading = .now()) -> Bool {
        store.openUntil == nil && !store.monitorCalled && selection?.isEmpty == false
            && LockDecision.remaining(state: store.unlockState, bonus: store.oneMoreMinute, parent: store.openedByParent, clock: clock) != nil
    }

    /// How long a call may take before the schedule is armed anew, which asks for another.
    static let monitorPatience: TimeInterval = 60

    /// Shields, and counts a fresh lock when a server window just ended: that is
    /// what makes "One more minute" available again.
    ///
    /// The notification extension can only try. It writes that down first, and the device no longer counts as open,
    /// or new time would open without a call from iOS.
    private func shieldAfterWindow(_ selection: FamilyActivitySelection, isTry: Bool = false) {
        OneMoreMinute.shielded(store: store)
        if isTry, let openUntil = store.openUntil { store.triedLock = openUntil }
        shield(selection)
        store.openUntil = nil
        if !isTry { store.triedLock = nil }
    }

    /// Has the monitor called every hour. The system keeps these schedules, so most of the time there is
    /// nothing to do. One that is refused is tried again at the next reconcile.
    private func keepRounds() {
        let center = schedules(), there = Set(center.activities)
        for (round, hour) in zip(DeviceActivityName.rounds, MonitorPlan.roundHours) where !there.contains(round) {
            guard (try? center.startMonitoring(round, during: DeviceActivitySchedule(
                intervalStart: DateComponents(hour: hour, minute: 0), intervalEnd: DateComponents(hour: hour + 1, minute: 0), repeats: true), events: [:])) != nil
            else { return }
        }
    }

    /// The shield's "One more minute" button: lifts the shield for 60 seconds if
    /// it's available, and queues the event for the server's history. Works offline.
    @discardableResult
    public func useOneMoreMinute(clock: ClockReading = .now()) -> Outcome? {
        guard OneMoreMinute.isAvailable(store: store, clock: clock) else { return nil }
        OneMoreMinute.start(store: store, clock: clock)
        return reconcile(clock: clock, by: .shieldButton)
    }

    /// Lifts the shield for 30 minutes, for a parent beside the device: only the page behind the PIN
    /// calls this. It didn't open if `openedByParent` is nil afterwards: no apps are chosen, or the
    /// system refused the schedule that brings the shield back.
    @discardableResult
    public func openForParent(clock: ClockReading = .now()) -> Outcome {
        if selection?.isEmpty == false { OpenedByParent.start(store: store, clock: clock) }
        return reconcile(clock: clock)
    }

    /// Ends those 30 minutes and nothing else: the child's own time runs on. If the system refuses the
    /// schedule for it, the device locks and keeps that time, and the next reconcile tries again.
    @discardableResult
    public func closeForParent(clock: ClockReading = .now()) -> Outcome {
        store.openedByParent = nil
        let running = childsTime(clock: clock) != nil
        let own = (store.unlockState, store.oneMoreMinute, store.lockEpoch, store.serverWindowSeen)
        let outcome = reconcile(clock: clock)
        if running, outcome == .shielded {
            (store.unlockState, store.oneMoreMinute, store.lockEpoch, store.serverWindowSeen) = own
        }
        return outcome
    }

    /// Until when a parent opened it, while that lasts.
    public func openedByParent(clock: ClockReading = .now()) -> Date? {
        UnlockPolicy.remaining(store.openedByParent, clock: clock).map(clock.wall.addingTimeInterval)
    }

    /// Until when the child's own time runs, if it does: the server's window or "one more minute".
    public func childsTime(clock: ClockReading = .now()) -> Date? {
        LockDecision.remaining(state: store.unlockState, bonus: store.oneMoreMinute, clock: clock).map(clock.wall.addingTimeInterval)
    }

    /// Records a fresh server window (already in local time) and reconciles. `said`: the server's time of its answer.
    @discardableResult
    public func update(unlockedUntil: Date?, said: Date? = nil, clock: ClockReading = .now()) -> Outcome {
        store.unlockState = UnlockState(unlockedUntil: unlockedUntil, synced: clock, said: said)
        return reconcile(clock: clock)
    }

    /// Forgets the window and shields immediately: credential removed, revoked (401)
    /// or no longer permitted (403).
    @discardableResult
    public func lockNow() -> Outcome {
        store.unlockState = nil
        store.oneMoreMinute = nil
        store.openedByParent = nil
        stopWindow(schedules())
        store.scheduledLockAt = nil
        store.scheduledEnd = nil
        return reconcile()
    }

    private func stopWindow(_ center: any LockSchedules) {
        let ours = center.activities.filter { [.grant, .backstop, .play].contains($0) }
        if !ours.isEmpty { center.stopMonitoring(ours) }
    }

    private func plan(_ selection: FamilyActivitySelection) -> ShieldPlan<ApplicationToken, ActivityCategoryToken> {
        // Communication and other always-allowed apps are taken out of the app
        // list and exempted from the category shield.
        ShieldPlan.make(applications: selection.applicationTokens, categories: selection.categoryTokens, alwaysAllowed: alwaysAllowed)
    }

    private func shield(_ selection: FamilyActivitySelection) {
        let plan = plan(selection)
        shields.put(plan.groups { (try? JSONEncoder().encode($0))?.base64EncodedString() ?? "" },
                    categories: plan.categories.map { .specific($0, except: plan.categoryExceptions) })
    }

    /// Arms the grant schedule for `lockAt` and its backstop, unless the same ones
    /// are already armed.
    ///
    /// No `stopMonitoring` first while the apps are open: `startMonitoring` overwrites an existing
    /// schedule, whereas stopping an ongoing interval fires `intervalDidEnd` in the extension.
    /// Skipping unchanged schedules avoids the "too tightly scheduled" error Apple
    /// warns about when an app restarts monitoring repeatedly. "Unchanged" is checked
    /// against the system's own record (`schedule(for:)`), not just what was stored.
    private func ensureMonitoring(lockAt: Date, clock: ClockReading, force: Bool) -> Bool {
        let center = schedules()
        // Negative after a restart: then nothing from before counts.
        let since = clock.monotonic - (store.armedAtMonotonic ?? .infinity)
        let unanswered = store.openUntil == nil && !store.monitorCalled && !(0..<Self.monitorPatience).contains(since)
        let isSame = since >= 0 && isArmed(lockAt: lockAt, clock: clock)
        if !force, !unanswered, isSame, center.activities.contains(.backstop) { return true }
        guard let plan = MonitorPlan.make(now: clock.wall, lockAt: lockAt) else { return false }
        let backstop = MonitorPlan.backstop(now: clock.wall, lockAt: lockAt)
        // Recorded before arming: overwriting a schedule may fire the old one's end
        // callback straight away, in the extension, while this call is still running,
        // and the extension must recognise both the callback and the new schedule.
        let previous = (store.scheduledLockAt, store.scheduledEnd, store.armedAtMonotonic, store.monitorCalled)
        // A call for this schedule still counts when only its backstop was missing.
        if !isSame { store.monitorCalled = false }
        store.armedAtMonotonic = clock.monotonic
        store.scheduledLockAt = lockAt
        store.scheduledEnd = plan.end
        // Developers report that a replaced schedule isn't always called at its start. Nothing is open: a clean start.
        if store.openUntil == nil { stopWindow(center) }
        do {
            try center.startMonitoring(.grant, during: DeviceActivitySchedule(
                intervalStart: plan.startComponents(), intervalEnd: plan.endComponents(), repeats: false, warningTime: plan.warningComponents), events: [:])
        } catch {
            // The system may still hold the schedule before. Whether it does is asked each time (`isArmed`).
            (store.scheduledLockAt, store.scheduledEnd, store.armedAtMonotonic, store.monitorCalled) = previous
            return false
        }
        // The backstop is best effort: the grant schedule alone is enough to lift.
        try? center.startMonitoring(.backstop, during: DeviceActivitySchedule(
            intervalStart: backstop.startComponents(), intervalEnd: backstop.endComponents(), repeats: false), events: [:])
        return true
    }

    /// Has the monitor called while the chosen apps are used, until well after the window that was just armed. Best effort,
    /// like the backstop: refused, it is tried again at the next reconcile.
    private func watchUse(of selection: FamilyActivitySelection, clock: ClockReading) {
        let center = schedules()
        guard let lockAt = store.scheduledLockAt, let plan = MonitorPlan.use(now: clock.wall, lockAt: lockAt),
              !Self.isArmed(center, .play, end: plan.end) else { return }
        let steps = MonitorPlan.useSteps(window: lockAt.timeIntervalSince(clock.wall)).map { minutes in
            (DeviceActivityEvent.Name("\(DeviceActivityName.play.rawValue).\(minutes)"),
             DeviceActivityEvent(applications: selection.applicationTokens, categories: selection.categoryTokens,
                                 threshold: DateComponents(hour: minutes / 60, minute: minutes % 60), includesPastActivity: false))
        }
        try? center.startMonitoring(.play, during: DeviceActivitySchedule(
            intervalStart: plan.startComponents(), intervalEnd: plan.endComponents(), repeats: false), events: Dictionary(uniqueKeysWithValues: steps))
    }

    /// Whether the system still holds the grant schedule that locks at `lockAt`.
    private func isArmed(lockAt: Date, clock: ClockReading) -> Bool {
        guard let armed = store.scheduledLockAt, abs(armed.timeIntervalSince(lockAt)) < 2,
              let end = store.scheduledEnd, end > clock.wall else { return false }
        return Self.isArmed(schedules(), .grant, end: end)
    }

    /// Whether the system still holds a schedule for `activity` ending at `end`.
    static func isArmed(_ center: any LockSchedules, _ activity: DeviceActivityName, end: Date) -> Bool {
        guard center.activities.contains(activity), let schedule = center.schedule(for: activity),
              let scheduledEnd = Calendar.current.date(from: schedule.intervalEnd) else { return false }
        return abs(scheduledEnd.timeIntervalSince(end)) < 2
    }

    // MARK: Setup self-test

    public enum SelfTestResult: Equatable, Sendable {
        case passed
        case sharedStorageUnavailable
        case monitoringFailed(String)
        case noResponse
    }

    /// Arms a throwaway schedule whose `intervalDidStart` makes the monitor extension
    /// echo a nonce through the App Group. Success proves the extension runs and that
    /// both processes read the same store.
    @MainActor
    public func runSelfTest(timeout: Duration = .seconds(10)) async -> SelfTestResult {
        guard store.isAvailable else { return .sharedStorageUnavailable }
        let nonce = UUID().uuidString
        store.selfTestEcho = nil
        store.selfTestNonce = nonce
        let center = DeviceActivityCenter()
        let now = Date()
        let plan = MonitorPlan(start: now, end: now.addingTimeInterval(MonitorPlan.minimumInterval), warningMinutes: nil)
        do {
            try center.startMonitoring(.selfTest, during: DeviceActivitySchedule(
                intervalStart: plan.startComponents(), intervalEnd: plan.endComponents(), repeats: false))
        } catch {
            return .monitoringFailed(error.localizedDescription)
        }
        defer { center.stopMonitoring([.selfTest]) }
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: timeout)
        while clock.now < deadline {
            if store.selfTestEcho == nonce { return .passed }
            try? await Task.sleep(for: .milliseconds(250))
        }
        return store.selfTestEcho == nonce ? .passed : .noResponse
    }

    /// Called by the monitor extension when the self-test interval starts.
    public func answerSelfTest() {
        store.selfTestEcho = store.selfTestNonce
    }
}

extension FamilyActivitySelection {
    var isEmpty: Bool {
        // Websites don't count: they are never shielded, so they would lock nothing.
        applicationTokens.isEmpty && categoryTokens.isEmpty
    }
}
