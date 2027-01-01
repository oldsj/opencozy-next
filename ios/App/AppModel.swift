import FamilyControls
import Foundation
import Observation
import UIKit

@MainActor
@Observable
final class AppModel {
    enum Phase: Equatable {
        case needsAuthorization
        case needsSetup
        case ready
    }

    // Screen state
    private(set) var authorizationStatus: AuthorizationStatus
    /// Bumped on pair, unpair and a change of servers: views depending on `isPaired` update, and an
    /// answer that was asked for before no longer counts.
    private(set) var pairingRevision = 0
    /// This device as the server last described it (name, child, household).
    private(set) var device: DeviceInfo?
    private(set) var unlockedUntil: Date?
    private(set) var lockOutcome: ScreenTimeLock.Outcome?
    /// Until when a parent opened this device behind the PIN, and until when the child's own time
    /// runs, while they do.
    private(set) var openedByParentUntil: Date?
    private(set) var childsTimeUntil: Date?
    private(set) var isRefreshing = false
    private var refreshQueued = false
    private(set) var lastSync: Date?
    private(set) var syncFailed = false
    /// Set when OpenCozy refused this device (`APIError.isRefusal`); the device is locked.
    private(set) var accessProblem: String?
    /// Orders screen-time responses so an older in-flight fetch can't overwrite a
    /// newer one (for example the fetch made right after a redemption in the web view).
    private var screenTimeRequested = 0
    private var screenTimeApplied = 0
    /// Re-runs the lock when the current window ends while the app is running, so
    /// relocking never depends on the monitor extension alone.
    @ObservationIgnored private var relockTask: Task<Void, Never>?
    /// Between tries to tell the server that ended time no longer counts (`confirmLocked`).
    @ObservationIgnored var confirmRetryDelay: Duration = .seconds(2)
    /// What the server last heard about the lock, and when (`reportLock`).
    @ObservationIgnored private var reported: (report: DeviceLockReport, at: ClockReading)?
    /// Right after a start the system can say for a moment that there is no permission.
    @ObservationIgnored var permissionDelay: Duration = .seconds(10)
    /// How long a sync waits for iOS to call the monitor.
    @ObservationIgnored var monitorDelay: Duration = .seconds(10)
    /// The clock a late lock is measured with. Tests bring their own: the time since the last start counts.
    @ObservationIgnored var clockNow: () -> ClockReading = { .now() }
    var errorMessage: String?

    /// The child this device belongs to, as the server last said.
    var childId: String? { device?.device.childId }
    var childName: String? { device?.device.childName }

    /// The pairings with both servers (`AppConfig.on`).
    private let pairings: AppConfig
    let lock: ScreenTimeLock
    /// No Family Controls calls: SwiftUI previews and tests.
    let isPreview: Bool
    /// Whether what the server says goes through the lock. A preview has none, unless it is given one.
    private let enforces: Bool
    private let preview: (any OpenCozyAPI)?
    private let session: URLSession

    init(config: AppConfig = AppConfig(), lock: ScreenTimeLock = ScreenTimeLock()) {
        self.pairings = config
        self.lock = lock
        self.isPreview = false
        self.enforces = true
        self.preview = nil
        self.session = .shared
        self.authorizationStatus = AuthorizationCenter.shared.authorizationStatus
        observeAuthorization()
    }

    /// Follows the system's published status instead of sampling it only at launch
    /// and foreground, which can briefly read `.notDetermined` after launch.
    private func observeAuthorization() {
        Task { [weak self] in
            for await status in AuthorizationCenter.shared.$authorizationStatus.values {
                guard let self else { return }
                let wasApproved = self.authorizationStatus == .approved
                self.authorizationStatus = status
                if status == .approved, !wasApproved { await self.refresh() }
            }
        }
    }

    /// SwiftUI previews and tests: no Family Controls calls. `api` stands in for the server.
    /// Without it, the app's own clients use `session`. With a `lock`, everything goes through that.
    init(preview api: (any OpenCozyAPI)?, config: AppConfig = AppConfig(), session: URLSession = .shared, lock: ScreenTimeLock? = nil,
         authorization: AuthorizationStatus = .approved) {
        self.pairings = config
        self.lock = lock ?? ScreenTimeLock(store: SharedStore(suiteName: "preview.\(UUID().uuidString)"))
        self.isPreview = true
        self.enforces = lock != nil
        self.preview = api
        self.session = session
        self.authorizationStatus = authorization
    }

    // MARK: Which server

    /// The server this device follows: the only one it knows, or the one in charge.
    var side: ServerSide {
        _ = pairingRevision
        return pairings.inCharge.side(old: pairings.on(.old).isKnown, new: pairings.on(.new).isKnown)
    }

    /// The pairing with that server.
    var config: AppConfig { pairings.on(side) }

    /// The pairing with the other server, while the device knows both.
    var otherConfig: AppConfig? {
        let other = pairings.on(side.other)
        return config.isKnown && other.isKnown ? other : nil
    }

    @ObservationIgnored private var isAskingWhoIsInCharge = false

    /// Asks the new server whether it has started, while this device knows both.
    private func followServerInCharge() async {
        let new = pairings.on(.new)
        guard otherConfig != nil, let origin = new.baseURL, let deviceId = new.deviceId, !isAskingWhoIsInCharge else { return }
        isAskingWhoIsInCharge = true
        defer { isAskingWhoIsInCharge = false }
        guard let started = await ServerInCharge.ask(origin, headers: ["X-OpenCozy-Device": deviceId.lowercased()], session: session),
              // Not unpaired or paired again in the meantime.
              new.deviceId == deviceId, pairings.inCharge.heard(started: started) else { return }
        await sideChanged()
    }

    /// A parent changes sides by hand, behind the PIN.
    func follow(_ side: ServerSide) async {
        guard side != self.side, pairings.on(side).isKnown else { return }
        pairings.inCharge.choose(side)
        await sideChanged()
    }

    /// Starts over with the other server: the web view, the push token and what the last one said
    /// about this device. The child's time that is running stays until the other server has answered.
    private func sideChanged() async {
        pairingRevision += 1
        device = nil
        accessProblem = nil
        errorMessage = nil
        registeredPushToken = nil
        reported = nil
        lock.store.openedByParent = nil
        await sync()
    }

    var phase: Phase {
        if authorizationStatus != .approved { return .needsAuthorization }
        if isPreview { return .ready }
        if !isPaired || lock.selection?.isEmpty ?? true { return .needsSetup }
        return .ready
    }

    private var api: (any OpenCozyAPI)? {
        if let preview { return preview }
        guard let url = config.baseURL, let signer else { return nil }
        switch side {
        case .old: return OldOpenCozyAPI(baseURL: url, signer: signer, session: session)
        case .new: return HTTPOpenCozyAPI(baseURL: url, signer: signer, session: session)
        }
    }

    /// Loading the Secure Enclave key reads the Keychain, so it's cached and dropped
    /// on pair and unpair.
    @ObservationIgnored private var cachedSigners: [ServerSide: DeviceRequestSigner?] = [:]
    private var signer: DeviceRequestSigner? {
        let config = config
        if let cached = cachedSigners[config.side] { return cached }
        let loaded = config.signer
        cachedSigners.updateValue(loaded, forKey: config.side)
        return loaded
    }

    /// Whether this device is paired (origin, device ID and a readable key).
    var isPaired: Bool {
        _ = pairingRevision
        if isPreview { return true }
        return config.baseURL != nil && signer != nil
    }

    // MARK: Authorization

    func refreshAuthorizationStatus() {
        guard !isPreview else { return }
        authorizationStatus = AuthorizationCenter.shared.authorizationStatus
    }

    /// Shows the system prompt; on a child's device a parent approves with their
    /// Apple Account (Family Sharing organiser or guardian).
    func requestAuthorization() async {
        guard !isPreview else { return }
        do {
            #if targetEnvironment(simulator)
            // A simulator has no child's Apple Account. As an individual it can be allowed, for a live run.
            try await AuthorizationCenter.shared.requestAuthorization(for: .individual)
            #else
            try await AuthorizationCenter.shared.requestAuthorization(for: .child)
            #endif
            errorMessage = nil
        } catch {
            errorMessage = "Screen Time permission wasn't granted: \(error.localizedDescription)"
        }
        refreshAuthorizationStatus()
    }

    // MARK: Sync

    /// Enforces the stored window, then refreshes the device and its screen time
    /// from the server. Called on launch, on returning to the foreground,
    /// periodically while open, when the web view reports a redemption
    /// (`screenTimeChanged`) or finishes loading a page, and when a window ends.
    ///
    /// While the device knows both servers, it also asks which one is in charge. The sync doesn't
    /// wait for that.
    func refresh() async {
        async let change: Void = followServerInCharge()
        await sync()
        await change
    }

    /// If a sync is already running, another pass is queued rather than dropped:
    /// the running pass may have read screen time before a redemption existed.
    private func sync() async {
        if enforces {
            noteLateLock()
            apply(lock.reconcile())
        }
        guard !isRefreshing else {
            refreshQueued = true
            return
        }
        isRefreshing = true
        defer { isRefreshing = false }
        repeat {
            refreshQueued = false
            await syncOnce()
            // It has opened since, and the server doesn't know.
            if await monitorAnswered() { refreshQueued = true }
        } while refreshQueued
    }

    /// Waits while the lock waits for the monitor (`ScreenTimeLock.waitsForMonitor`). Returns whether the device
    /// has opened since the app last looked. If the app is suspended here, the monitor opens it all the same.
    @discardableResult
    private func monitorAnswered(within patience: Int = 1) async -> Bool {
        guard enforces, lockOutcome == .shielded else { return false }
        let deadline = ContinuousClock.now + monitorDelay * patience
        while lock.waitsForMonitor(), ContinuousClock.now < deadline { try? await Task.sleep(for: .milliseconds(250)) }
        guard !lock.waitsForMonitor() else { return false }
        apply(lock.reconcile())
        return lockOutcome != .shielded
    }

    private func syncOnce() async {
        guard let api else { return }
        // Nothing is locked, and nothing else is worth asking. But parents have to hear it.
        guard phase == .ready else { return await reportLock(api: api) }
        let pairing = pairingRevision
        do {
            // The server owns which child this device belongs to.
            let info = try await api.device()
            // Unpaired, paired again or changed sides meanwhile: these answers no longer count.
            guard pairing == pairingRevision else { return }
            if let child = info.device.childId { belongs(to: child) }
            device = info
            guard let childId = info.device.childId else { throw SetupError.noChild }
            // The lock first: nothing after it may keep it from hearing what the server says now.
            var ended = try await fetchScreenTime(api: api, childId: childId)
            var confirmed: Set<String> = []
            while let window = ended, confirmed.insert(window).inserted {
                try await confirmLocked(window, api: api)
                // The answer means "heard", not "banked": if the window was over by then, the server
                // changed nothing and now names the next one.
                ended = try await fetchScreenTime(api: api, childId: childId)
            }
            guard pairing == pairingRevision else { return }
            await reportLock(api: api)
            guard pairing == pairingRevision else { return }
            try await uploadShieldEvents(api: api)
            let asked = try await sendQueuedTimeRequest(api: api, childId: childId)
            await registerPushTokenIfNeeded()
            // So the shield says that a parent was asked.
            if asked { try await fetchScreenTime(api: api, childId: childId) }
            guard pairing == pairingRevision else { return }
            lastSync = Date()
            syncFailed = false
            accessProblem = nil
            errorMessage = nil
        } catch {
            guard pairing == pairingRevision else { return }
            // Keep the last server-confirmed window (already enforced above): an
            // offline device finishes time it was granted but never gains more.
            syncFailed = true
            handleRejection(error)
            errorMessage = error.localizedDescription
        }
    }

    /// Before the lock is put right: it should have been back a while ago. Only while the device is in use, or
    /// unlocked behind another app. One that lay asleep was open for nobody.
    private func noteLateLock() {
        let clock = clockNow()
        lock.checkTriedLock(clock: clock)
        guard UIApplication.shared.isProtectedDataAvailable, let since = lock.openTooLongSince(clock: clock) else { return }
        lock.store.lateLock = LateLock(over: since, locked: clock.wall)
    }

    /// Tells the server whether anything is locked here, if that is news. A failure is tried again at the
    /// next sync, and never keeps the rest of it back.
    private func reportLock(api: any OpenCozyAPI) async {
        guard enforces else { return }
        let pairing = pairingRevision
        if authorizationStatus != .approved, reported?.report.state != .noPermission {
            try? await Task.sleep(for: permissionDelay)
            refreshAuthorizationStatus()
            // Then the sync that was queued when it came back says more.
            guard authorizationStatus != .approved, pairing == pairingRevision else { return }
            lock.permissionLost()
        }
        let clock = ClockReading.now(), late = lock.store.lateLock
        let report = DeviceLockReport(lock, permitted: authorizationStatus == .approved, clock: clock)
        if let reported, report.isOldNews(after: reported.report, seconds: clock.monotonic - reported.at.monotonic) { return }
        do {
            try await api.reportLock(report)
            guard pairing == pairingRevision else { return }
            reported = (report, clock)
            if lock.store.lateLock == late { lock.store.lateLock = nil }
        } catch {}
    }

    /// Sends "one more minute" uses recorded on the shield, then forgets the ones
    /// the server now holds. Rejections fail the sync like any signed request.
    private func uploadShieldEvents(api: any OpenCozyAPI) async throws {
        let pending = lock.store.pendingEvents
        guard !pending.isEmpty else { return }
        let now = ClockReading.now()
        let recorded = try await api.screenTimeEvents(pending.map { ScreenTimeEventUpload($0, now: now) })
        lock.store.acknowledge(recorded)
    }

    // MARK: Push (kid pushes: a TV is waiting, TV time almost up, a parent answered)

    private var pushToken: String?
    private var registeredPushToken: String?

    func didReceivePushToken(_ token: Data) async {
        pushToken = token.map { String(format: "%02x", $0) }.joined()
        await registerPushTokenIfNeeded()
    }

    /// Sent once per token while paired; a failure retries at the next sync.
    private func registerPushTokenIfNeeded() async {
        guard let api, let pushToken, pushToken != registeredPushToken else { return }
        do {
            try await api.registerPushToken(PushTokenRequest(token: pushToken, environment: .current, appEndsAt: AppEnd.current))
            registeredPushToken = pushToken
        } catch {
            // Pushes are a convenience; the next sync tries again.
        }
    }

    /// Sends a request for more time made on the shield. Kept for a retry only
    /// when it may not have been recorded; a definite answer (sent, or refused
    /// because a parent just said no) clears it. Returns whether there was one.
    private func sendQueuedTimeRequest(api: any OpenCozyAPI, childId: String) async throws -> Bool {
        guard let queued = lock.store.queuedTimeRequest else { return false }
        do {
            _ = try await api.askForTime(childId: childId, requestId: queued.requestId)
            lock.store.queuedTimeRequest = nil
        } catch let error as APIError where !error.isRetryable {
            lock.store.queuedTimeRequest = nil
            guard case .server(409, _, _) = error else { throw error }
        }
        return true
    }

    /// Tells the server that this device no longer stays open for the time a parent ended, because
    /// only then does it bank what was left. Call it after the earlier end is stored and enforced,
    /// never before: the time could be used twice.
    ///
    /// Nothing about it is kept here. The server names the window at every sync until it has been
    /// told, so after a lost answer or a restart the same request is sent again.
    private func confirmLocked(_ window: String, api: any OpenCozyAPI) async throws {
        // A few tries at once: less is left every second, and in the background no sync may
        // follow for a while.
        for attempt in 1... {
            do {
                return try await api.confirmLocked(window: window)
            } catch let error as APIError where error.isRetryable && attempt < 3 {
                try? await Task.sleep(for: confirmRetryDelay)
            }
        }
    }

    /// The server said whose device this is. The stored child also holds after a restart. Without one
    /// (just updated) nothing is known to be wrong, so time that runs isn't cut off: the next screen
    /// time replaces it, and stores the child.
    private func belongs(to childId: String) {
        guard let previous = lock.store.childId ?? self.childId, previous != childId else { return }
        childChanged(to: childId)
    }

    /// The device was reassigned to another child. Nothing of the previous child's
    /// carries over: the device locks until the new child's screen time is applied. Before it asks for
    /// that, because then the server takes the previous child's time as over, and may give it back.
    private func childChanged(to childId: String) {
        unlockedUntil = nil
        lock.store.oneMoreMinute = nil
        lock.store.openedByParent = nil
        show(lock.update(unlockedUntil: nil))
        OneMoreMinute.startOver(store: lock.store)
        // What the previous child did on the shield isn't the new child's to send.
        lock.store.pendingEvents = []
        lock.store.queuedTimeRequest = nil
        lock.store.shieldContent = nil
        // Last: cut off before this, the next sync does it again.
        lock.store.childId = childId
    }

    /// Fetches and applies screen time, ignoring a response older than one already
    /// applied. Returns the first window a parent ended early, once this device no longer stays
    /// open for it.
    @discardableResult
    private func fetchScreenTime(api: any OpenCozyAPI, childId: String) async throws -> String? {
        screenTimeRequested += 1
        let ticket = screenTimeRequested, pairing = pairingRevision
        let (screen, receivedAt) = try await api.screenTime(childId: childId)
        guard ticket > screenTimeApplied, pairing == pairingRevision else { return nil }
        screenTimeApplied = ticket
        return applyScreenTime(screen, receivedAt: receivedAt, childId: childId) ? screen.ending?.window : nil
    }

    /// What a revoked, unassigned or refused device says (the kid view's words).
    static var reconnectMessage: String {
        let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        return "Ask an adult to check this \(device). It needs to be connected to \(AppName.text) again."
    }

    /// A revoked or unassigned device (401) or lost permission (403) locks at once
    /// instead of letting the stored window run on, but only when OpenCozy itself says so
    /// (`APIError.isRefusal`). Anything else changes nothing.
    private func handleRejection(_ error: Error) {
        guard error as? SetupError == .noChild || (error as? APIError)?.isRefusal == true else { return }
        accessProblem = Self.reconnectMessage
        unlockedUntil = nil
        show(lock.lockNow())
        if !isPreview { WebDataGate.shared.reset() }
    }

    /// Stores and enforces when this device locks. Returns whether it now follows `screen`.
    private func applyScreenTime(_ screen: ScreenTime, receivedAt: Date, childId: String) -> Bool {
        // Another child's time (the device was reassigned mid-sync) never unlocks this one.
        let mine = screen.childId == childId
        let local = mine ? screen.unlockedUntil.map {
            ClockSkew.localDate(for: $0, serverTime: screen.serverTime, receivedAt: receivedAt)
        } : nil
        // After the window: until then the stored one may still be another child's.
        defer { if mine { lock.store.childId = childId } }
        guard enforces else {
            unlockedUntil = local
            return mine
        }
        // The lists first: the reconcile in update applies them.
        if let webFilter = screen.webFilter { lock.store.webFilterLists = webFilter }
        // A parent ended time: "one more minute" ends with it, or the device would stay open for it.
        // What a parent opened on the device itself runs on: none of it is the child's.
        if screen.ending != nil { lock.store.oneMoreMinute = nil }
        let outcome = lock.update(unlockedUntil: local, said: screen.serverTime)
        apply(outcome)
        storeShieldContent(screen, receivedAt: receivedAt)
        // Without a readable selection nothing is locked, whatever was stored.
        return mine && outcome != .noSelection
    }

    /// What the shield says while locked: the household's message, when
    /// allowed hours open and the banked time, as of this sync.
    private func storeShieldContent(_ screen: ScreenTime, receivedAt: Date) {
        let local = { (date: Date?) in date.map { ClockSkew.localDate(for: $0, serverTime: screen.serverTime, receivedAt: receivedAt) } }
        let hours = screen.hoursNow
        lock.store.shieldContent = ShieldContent(
            message: device?.household.lockMessage ?? ShieldText.defaultMessage,
            bankedSeconds: screen.bankedSeconds,
            opensAt: hours?.open == false ? local(hours?.opensAt) : nil,
            closesAt: hours?.open == true ? local(hours?.closesAt) : nil,
            ask: screen.timeRequest.flatMap { $0.state == .pending ? .pending : $0.state == .declined ? .declined : nil })
    }

    /// What the screens say about the lock.
    private func show(_ outcome: ScreenTimeLock.Outcome) {
        lockOutcome = outcome
        openedByParentUntil = outcome == .shielded ? nil : lock.openedByParent()
        childsTimeUntil = lock.childsTime()
    }

    /// The same, and comes back when that ends.
    private func apply(_ outcome: ScreenTimeLock.Outcome) {
        show(outcome)
        unlockedUntil = currentStoredWindow()
        scheduleRelock()
    }

    /// The window only counts as open if the shield is actually lifted.
    private func currentStoredWindow() -> Date? {
        if case .unlocked(let until) = lockOutcome { return until }
        return nil
    }

    /// While the app runs, reconciles (and re-syncs) a second after the window
    /// ends: the shield comes back on time even if no monitor callback arrives. Also when only what a
    /// parent opened ends, so that Parent setup says so.
    private func scheduleRelock() {
        relockTask?.cancel()
        relockTask = nil
        guard let until = openedByParentUntil ?? unlockedUntil else { return }
        let delay = until.timeIntervalSinceNow + 1
        relockTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(1, delay)))
            guard !Task.isCancelled else { return }
            await self?.refresh()
        }
    }

    // MARK: Web session

    /// A one-time URL that signs the web view in as this device's child
    /// (`POST /api/device/web-session`, signed). Only an exchange URL on the
    /// paired origin is accepted. A revoked or unassigned device locks, as in sync.
    func webSessionURL() async throws -> URL {
        guard let api, let origin = config.baseURL else {
            throw APIError.notConfigured
        }
        let pairing = pairingRevision
        do {
            let response = try await api.webSession()
            guard let url = DeviceWebSession.resolve(response.url, origin: origin) else {
                throw APIError.decoding("The sign-in link isn't on \(origin.host() ?? "the \(AppName.text) server").")
            }
            return url
        } catch {
            if pairing == pairingRevision { handleRejection(error) }
            throw error
        }
    }

    // MARK: Parent setup

    enum SetupError: LocalizedError, Equatable {
        case invalidPairingCode
        case noChild

        var errorDescription: String? {
            switch self {
            case .invalidPairingCode: "That isn't a pairing code from \(AppName.text). In \(AppName.text), open Manage → Devices → Pair a device."
            case .noChild: "Ask an adult to check this device. It needs to be connected to \(AppName.text) again."
            }
        }
    }

    /// Pairs this device: a new Secure Enclave key, registered with the server using
    /// the scanned token or typed code. The previous pairing with that server (if any) is
    /// replaced only once the server accepts the new key. The other server's stays.
    func pair(_ input: PairingInput, deviceName: String, pairing: any DevicePairingAPI = HTTPDevicePairingAPI()) async throws -> PairedDevice {
        let serverBefore = self.config.baseURL
        let (key, blob) = try pairings.keys.generate()
        let name = String(deviceName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        var request = DevicePairRequest(publicKey: key.publicKeyX963.base64EncodedString(),
                                        platform: DevicePlatform.current,
                                        name: name.isEmpty ? "Child's device" : name)
        switch input {
        case .token(_, let token): request.token = token
        case .code(_, let code): request.code = code
        }
        try request.prove(with: key)
        let paired = try await pairing.pair(origin: input.origin, request)
        let config = pairings.on(paired.side)
        config.keys.save(blob)
        config.purgeLegacyCredential()
        config.deviceId = paired.info.device.id
        config.baseURL = input.origin
        config.clock.observe(serverTime: paired.info.serverTime, receivedAt: paired.receivedAt)
        if paired.side == .new { config.inCharge.forgetAnswer() }
        cachedSigners = [:]
        pairingRevision += 1
        // On another server now.
        if let serverBefore, self.config.baseURL != serverBefore { lock.store.openedByParent = nil }
        reported = nil
        // What the server in use said still holds when the other one was paired beside it.
        if paired.side == side {
            // At once: the next request may get lost.
            if let child = paired.info.device.childId { belongs(to: child) }
            registeredPushToken = nil
            accessProblem = nil
            device = nil
        }
        await refresh()
        if !isPreview { AppDelegate.registerForPush() }
        return paired
    }

    /// Forgets the pairing here, with both servers, and locks. An adult should also revoke the
    /// device in Manage → Devices.
    func unpair() {
        for side in [ServerSide.old, .new] { pairings.on(side).forgetPairing() }
        pairings.inCharge.forget()
        cachedSigners = [:]
        pairingRevision += 1
        device = nil
        show(lock.lockNow())
        OneMoreMinute.startOver(store: lock.store)
        unlockedUntil = nil
        if !isPreview { WebDataGate.shared.reset() }
    }

    /// Set when the App Group can't be reached (a signing/capability problem).
    var sharedStorageProblem: String? {
        lock.isSharedStorageAvailable || isPreview ? nil : ScreenTimeLock.SelectionError.sharedStorageUnavailable.localizedDescription
    }

    /// Saves the parent's selection. Returns an error message if it was refused.
    func saveSelection(_ selection: FamilyActivitySelection) async -> String? {
        var problem: String?
        do {
            try lock.saveSelection(selection)
        } catch {
            problem = error.localizedDescription
        }
        await refresh()
        return problem
    }

    /// Saves the apps that are never locked (Messages, FaceTime, Phone, Contacts).
    func saveAlwaysAllowed(_ selection: FamilyActivitySelection) async -> String? {
        var problem: String?
        do { try lock.saveAlwaysAllowed(selection) } catch { problem = error.localizedDescription }
        await refresh()
        return problem
    }

    /// Why a parent can't open this device here now, and what to do about it.
    var openingNeeds: String? {
        if authorizationStatus != .approved { return "Screen Time permission is missing. Request it under Status." }
        if lock.selection?.isEmpty ?? true { return "No apps are chosen yet. Choose apps to lock first." }
        // The next sync would lock it again.
        if isPaired, accessProblem != nil { return "\(AppName.text) refused this device, so it stays locked. Pair it again first." }
        return nil
    }

    /// Opens the locked apps for 30 minutes, without asking a server. Only the page behind the PIN
    /// calls this. Returns a message if they didn't open.
    func openForParent() async -> String? {
        if let openingNeeds { return openingNeeds }
        apply(lock.openForParent())
        // Longer than a sync, which may run in the background: a parent stands beside it.
        await monitorAnswered(within: 3)
        if openedByParentUntil != nil { return nil }
        // Not later either, when nobody expects it.
        if lock.openedByParent() != nil { closeForParent() }
        return "This device couldn't set the time to lock again, so the 30 minutes didn't start. Try again in a minute."
    }

    /// "Lock now", behind the PIN: ends those 30 minutes. The child's own time runs on.
    func closeForParent() { apply(lock.closeForParent()) }

    /// Checks that the monitor extension runs and shares the App Group.
    func runSelfTest() async -> String {
        guard !isPreview else { return "Not available in previews." }
        switch await lock.runSelfTest() {
        case .passed: return "Passed: the monitor extension responded through the shared App Group."
        case .sharedStorageUnavailable: return ScreenTimeLock.SelectionError.sharedStorageUnavailable.localizedDescription
        case .monitoringFailed(let reason): return "Failed: Screen Time refused the test schedule (\(reason))."
        case .noResponse: return "Failed: the monitor extension didn't answer. Check that the app and the monitor share the same App Group, then try again."
        }
    }
}
