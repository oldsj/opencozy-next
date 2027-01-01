import CryptoKit
import Foundation
import Observation

/// Parent device settings for one server: its origin (not secret) and the parent session token
/// (Keychain only). The new server's token is where the notification extension can read it too (`PhoneAccess`).
struct ParentStore: Sendable {
    /// Whose settings these are. The old server's keep the names they have always had, so they survive
    /// the update. The new server's sit beside them (`on(_:)`).
    private(set) var side = ServerSide.old
    private var prefix: String { side == .old ? "" : "new." }
    private var baseURLKey: String { prefix + "parent.baseURL.v1" }
    private var tokenAccount: String { prefix + "parent-session.v1" }
    private var sessionIdKey: String { prefix + "parent.sessionId.v1" }
    private static let webHandoffOffKey = "parent.webHandoffOff.v1"
    private static let phoneNameKey = "parent.phoneName.v1"

    var keychain = Keychain()
    /// Shared with the notification extension.
    var shared: Keychain
    var defaultsSuite: String?

    init(keychain: Keychain = Keychain(), shared: Keychain? = nil, defaultsSuite: String? = nil) {
        self.keychain = keychain
        self.shared = shared ?? PhoneAccess.place(beside: keychain)
        self.defaultsSuite = defaultsSuite
    }

    private var defaults: UserDefaults { defaultsSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard }

    func on(_ side: ServerSide) -> ParentStore {
        var store = self
        store.side = side
        return store
    }

    /// Which server the phone follows when it knows both.
    var inCharge: ServerInCharge { ServerInCharge(prefix: "parent.", defaultsSuite: defaultsSuite) }

    var isKnown: Bool { baseURL != nil }

    var baseURL: URL? {
        get { defaults.string(forKey: baseURLKey).flatMap(URL.init(string:)) }
        nonmutating set { defaults.set(newValue?.absoluteString, forKey: baseURLKey) }
    }

    /// The name this phone's session gets in Manage → Devices.
    var phoneName: String? {
        get { defaults.string(forKey: Self.phoneNameKey) }
        nonmutating set { defaults.set(newValue, forKey: Self.phoneNameKey) }
    }

    /// Old server only. Set by Stop notifications, and when an adult revokes this phone (401 on its
    /// session), so a web sign-in doesn't quietly turn notifications back on. Only
    /// Turn on notifications under the bell clears it.
    var webHandoffOff: Bool {
        get { defaults.bool(forKey: Self.webHandoffOffKey) }
        nonmutating set { defaults.set(newValue, forKey: Self.webHandoffOffKey) }
    }

    /// This phone session's id (not a secret): part of every decision's
    /// idempotency key, so it must be known even on a cold launch from a
    /// notification action, before the session is loaded.
    var sessionId: String? {
        get { defaults.string(forKey: sessionIdKey) }
        nonmutating set { defaults.set(newValue, forKey: sessionIdKey) }
    }

    var token: String? {
        get {
            guard side == .new else { return ownToken }
            return switch PhoneAccess.find(in: shared) {
            case .access(let access): access.token
            case .nothing: moveToken()
            case .unreadable: ownToken
            }
        }
        nonmutating set {
            if side == .new {
                if let newValue, share(newValue) { return }
                PhoneAccess.forget(in: shared)
            }
            keychain.set(newValue, for: tokenAccount)
        }
    }

    /// Where only the app can read it: the old server's, and the new one's from an app before the extension.
    private var ownToken: String? { keychain.string(for: tokenAccount).flatMap { $0.isEmpty ? nil : $0 } }

    /// The first time after the update. If it can't be shared it stays where it is, and the phone signed in.
    private func moveToken() -> String? {
        guard let token = ownToken else { return nil }
        _ = share(token)
        return token
    }

    /// The app's own copy goes only once the shared one can be read.
    private func share(_ token: String) -> Bool {
        guard let origin = baseURL, PhoneAccess(origin: origin, token: token).save(in: shared) else { return false }
        keychain.set(nil as String?, for: tokenAccount)
        return true
    }
}

/// Parent mode, native side: the server the web view opens, and this phone's parent session for
/// push, lock-screen Approve/Reject and, on the new server, the web view's own sign-in (the approval
/// list is kept only to sync the badge and delivered notifications). The inbox
/// itself is the web app. Never touches Family Controls.
@MainActor
@Observable
final class ParentModel {
    private(set) var household: HouseholdInfo?
    private(set) var session: ParentSessionInfo?
    private(set) var approvals: [InboxItem] = []
    private(set) var pendingCount = 0
    private(set) var isLoading = false
    /// Approval IDs with a decision in flight.
    private(set) var busy: Set<String> = []
    /// The last request couldn't reach the server.
    private(set) var isUnreachable = false
    var errorMessage: String?

    static let addressHint = "Enter the \(AppName.text) address, for example https://opencozy.example.org."

    /// What the phone knows of both servers (`ParentStore.on`).
    let stores: ParentStore
    private let makeAPI: (@Sendable (URL, String?) -> any ParentAPI)?
    private let urlSession: URLSession
    /// Badge and delivered-notification housekeeping; replaced in tests.
    private let notifier: ApprovalNotifier
    private let webData: WebDataGate
    private var pushToken: String?
    private var registeredPushToken: String?
    /// Counts changes to `stores`, which views can't observe.
    private var revision = 0

    /// `makeAPI` stands in for the server in tests. Without it the app's own clients use `session`.
    init(store: ParentStore = ParentStore(),
         makeAPI: (@Sendable (URL, String?) -> any ParentAPI)? = nil,
         session: URLSession = .shared,
         notifier: ApprovalNotifier = .system,
         webData: WebDataGate = .shared) {
        self.stores = store
        self.webData = webData
        self.makeAPI = makeAPI
        self.urlSession = session
        self.notifier = notifier
    }

    // MARK: Which server

    /// The server this phone follows: the only one it knows, or the one in charge.
    var side: ServerSide {
        _ = revision
        return stores.inCharge.side(old: stores.on(.old).isKnown, new: stores.on(.new).isKnown)
    }

    var store: ParentStore { stores.on(side) }

    /// The OpenCozy server the web view opens.
    var origin: URL? { store.baseURL }

    /// The other server, while the phone knows both.
    var otherSide: ServerSide? {
        let other = side.other
        return stores.on(side).isKnown && stores.on(other).isKnown ? other : nil
    }

    /// Whose the web view's cookies are. The same for both servers, so changing sides keeps the old
    /// server's sign-in for a way back.
    var webDataOwner: URL? { stores.on(.old).baseURL ?? origin }

    var isSignedIn: Bool { isSignedIn(on: side) }

    func isSignedIn(on side: ServerSide) -> Bool {
        _ = revision
        return stores.on(side).isKnown && stores.on(side).token != nil
    }

    private var api: (any ParentAPI)? { api(on: side) }

    /// The server and session that requests go out with. An answer to another one no longer counts:
    /// the phone changed sides or signed in again, and a 401 for the session before says nothing.
    private var credential: [String] { [side.rawValue, store.token ?? ""] }

    private func api(on side: ServerSide) -> (any ParentAPI)? {
        let store = stores.on(side)
        guard let url = store.baseURL, let token = store.token else { return nil }
        return api(at: url, token: token, side)
    }

    private func api(at url: URL, token: String?, _ side: ServerSide) -> any ParentAPI {
        if let makeAPI { return makeAPI(url, token) }
        return switch side {
        case .old: OldParentAPI(baseURL: url, token: token, session: urlSession)
        case .new: HTTPParentAPI(baseURL: url, token: token, session: urlSession)
        }
    }

    private var isAskingWhoIsInCharge = false

    /// Asks the new server whether it has started, while this phone knows both.
    private func followServerInCharge() async {
        let new = stores.on(.new)
        guard stores.on(.old).isKnown, let url = new.baseURL, let token = new.token, !isAskingWhoIsInCharge else { return }
        isAskingWhoIsInCharge = true
        defer { isAskingWhoIsInCharge = false }
        guard let started = await ServerInCharge.ask(url, headers: ["Authorization": "Bearer \(token)"], session: urlSession),
              // Not signed out or in again in the meantime.
              new.token == token, stores.inCharge.heard(started: started) else { return }
        await sideChanged()
    }

    /// A parent changes sides by hand.
    func follow(_ side: ServerSide) async {
        guard side != self.side, stores.on(side).isKnown else { return }
        stores.inCharge.choose(side)
        await sideChanged()
    }

    private func sideChanged() async {
        revision += 1
        forgetWhatWasSaid()
        errorMessage = nil
        isUnreachable = false
        await registerPushTokenIfNeeded()
        await sync()
    }

    // MARK: Connecting

    /// Connects this phone to the OpenCozy at an address, old or new. The new one is signed in to in
    /// `sheet` first; the old one in the web view, later. Returns false for an address that isn't
    /// https (or this machine), or when it didn't work; `errorMessage` says why.
    @discardableResult
    func connect(_ server: String, sheet: PhoneSignIn.Sheet) async -> Bool {
        guard let url = BaseURL.parse(server) else {
            errorMessage = Self.addressHint
            return false
        }
        do {
            switch try await ServerInCharge.side(of: url, session: urlSession) {
            case .new: return await signIn(at: url, sheet: sheet)
            case .old:
                let old = stores.on(.old)
                if url != old.baseURL { clearSession(on: .old) }
                old.baseURL = url
                revision += 1
                errorMessage = nil
                return true
            }
        } catch {
            handle(error, signingIn: true)
            return false
        }
    }

    /// Signs in to the new server: once to connect the phone, and again whenever the web app needs a
    /// recent sign-in. The session it replaces is signed out. Errors are left in `errorMessage`.
    @discardableResult
    func signIn(at url: URL, sheet: PhoneSignIn.Sheet) async -> Bool {
        let attempt = PhoneSignIn()
        let new = stores.on(.new)
        do {
            let code = try PhoneSignIn.code(in: try await sheet(attempt.page(at: url)))
            let result = try await api(at: url, token: nil, .new)
                .signIn(PhoneSignInRequest(code: code, verifier: attempt.verifier, deviceName: phoneName))
            let replaced = api(on: .new)
            if url != new.baseURL { new.inCharge.forgetAnswer() }
            new.baseURL = url
            new.token = result.token
            new.sessionId = result.session.id
            revision += 1
            // Nothing waits for this one: it expires by itself if it can't be reached.
            if let replaced { Task { try? await replaced.signOut() } }
            errorMessage = nil
            isUnreachable = false
            // Beside the old server, nothing else changes until the new one is in charge.
            if side == .new {
                session = result.session
                household = result.me.household
                registeredPushToken = nil
                await registerPushTokenIfNeeded()
            }
            await refresh()
            return true
        } catch {
            handle(error, signingIn: true)
            return false
        }
    }

    /// The cookie that signs the web view in to the new server as this phone's adult.
    func webSession() async throws -> [HTTPCookie] {
        guard let api else { throw APIError.notConfigured }
        let asked = credential
        do {
            return try await api.webSession()
        } catch {
            if asked == credential { handle(error) }
            throw error
        }
    }

    /// Forgets both servers (and this phone's sessions), and wipes the
    /// web view's cookies so nothing signed in survives into another role.
    func disconnect() async {
        webData.reset()
        let apis = [ServerSide.old, .new].compactMap(api(on:))
        for side in [ServerSide.old, .new] {
            clearSession(on: side)
            stores.on(side).baseURL = nil
        }
        stores.inCharge.forget()
        revision += 1
        await signOut(apis)
    }

    /// Best effort: the server also drops the push token when the session goes.
    private func signOut(_ apis: [any ParentAPI]) async {
        await withTaskGroup { group in
            for api in apis { group.addTask { try? await api.signOut() } }
        }
    }

    /// What this phone is called in Manage → Devices: the parent's choice, or a
    /// suggestion that tells phones apart (`DeviceName`).
    var phoneName: String {
        get { stores.phoneName ?? DeviceName.suggested() }
        set {
            let trimmed = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
            stores.phoneName = trimmed.isEmpty ? nil : String(trimmed.prefix(80))
        }
    }

    // MARK: From the old server's web sign-in

    enum WebHandoff: Equatable {
        /// This phone now has its notification session.
        case enabled
        /// Nothing to do: already on, turned off by the parent, no server, or busy.
        case skipped
        /// The web view isn't signed in as an adult (401/403).
        case notSignedIn
        /// Unreachable or a server error; the next page tries again.
        case failed
    }

    private var handingOff = false

    /// Turns the web view's adult sign-in into this phone's notification session
    /// (`POST /api/parent-sessions` with the web cookie, sent natively by `mint`),
    /// so the parent doesn't sign in twice. `mint` returns nil when there's no web
    /// cookie to use. Quiet on failure.
    @discardableResult
    func enableFromWebSession(deviceName: String,
                              mint: @MainActor (_ deviceName: String) async throws -> (status: Int, body: Data)?) async -> WebHandoff {
        guard side == .old, let url = origin, !isSignedIn, !store.webHandoffOff, !handingOff else { return .skipped }
        handingOff = true
        defer { handingOff = false }
        let name = String(deviceName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        do {
            guard let (status, body) = try await mint(name.isEmpty ? "Parent device" : name) else { return .notSignedIn }
            switch status {
            case 200, 201:
                let result = try APIDates.decoder().decode(OldPhoneSession.self, from: body)
                // The server may have changed while the request was out.
                guard side == .old, origin == url, !isSignedIn, let token = result.token else { return .skipped }
                store.token = token
                store.sessionId = result.session.id
                revision += 1
                session = result.session.info
                household = result.household
                errorMessage = nil
                isUnreachable = false
                await registerPushTokenIfNeeded()
                await refresh()
                return .enabled
            case 401, 403: return .notSignedIn
            default: return .failed
            }
        } catch {
            return .failed
        }
    }

    /// Stop notifications under the bell, on the old server: signs this phone's notification
    /// session out and keeps later web sign-ins from turning it back on.
    func stopNotifications() async {
        store.webHandoffOff = true
        await signOut()
    }

    /// Turn on notifications under the bell: the next `enableFromWebSession` may work again.
    func allowNotifications() { stores.webHandoffOff = false }

    /// Signs this phone out of the server in charge. On the new server that ends the web view's
    /// session too, so its cookies go.
    func signOut() async {
        let side = self.side, apis = [api].compactMap(\.self)
        if side == .new { webData.reset() }
        clearSession(on: side)
        await signOut(apis)
    }

    private func clearSession(on side: ServerSide) {
        let isInUse = side == self.side
        stores.on(side).token = nil
        stores.on(side).sessionId = nil
        revision += 1
        if isInUse { forgetWhatWasSaid() }
    }

    /// What the server in use said about this phone and its inbox.
    private func forgetWhatWasSaid() {
        session = nil
        household = nil
        approvals = []
        pendingCount = 0
        registeredPushToken = nil
        Task { await notifier.sync([], 0) }
    }

    // MARK: Inbox

    /// While the phone knows both servers, it also asks which one is in charge. The inbox doesn't
    /// wait for that.
    func refresh() async {
        async let change: Void = followServerInCharge()
        await sync()
        await change
    }

    private var syncAgain = false

    private func sync() async {
        guard !isLoading else {
            syncAgain = true
            return
        }
        isLoading = true
        defer { isLoading = false }
        repeat {
            syncAgain = false
            await syncOnce()
        } while syncAgain
    }

    private func syncOnce() async {
        guard let api else { return }
        let asked = credential
        do {
            let inbox = try await api.inbox()
            guard asked == credential else { return }
            apply(inbox)
            if household == nil, let info = try? await api.session(), asked == credential { know(info) }
        } catch {
            if asked == credential { handle(error) }
        }
    }

    private func know(_ info: SessionResponse) {
        session = info.session
        household = info.me.household
        store.sessionId = info.session.id
    }

    private func apply(_ result: InboxResponse) {
        approvals = result.items.sorted { ($0.submittedAt, $0.id) < ($1.submittedAt, $1.id) }
        let questions = (result.tvs?.tvs ?? []).compactMap(\.prompt?.id)
        pendingCount = result.pendingCount ?? approvals.count + questions.count
        isUnreachable = false
        errorMessage = nil
        let ids = Set(approvals.map(\.id) + questions), count = pendingCount
        Task { await notifier.sync(ids, count) }
    }

    enum Outcome: Equatable {
        /// The server recorded (or had already recorded) this decision.
        case done
        /// Another parent acted (`already_decided`), the child withdrew it, or the child was archived.
        case alreadyHandled
        case failed
    }

    /// A tap on a TV's question, and when its notification came.
    private struct Watch {
        var answer: TVAnswer
        var shown: Date
    }

    /// Whether a refusal means that nothing waits any more. The new server has others that are about this answer
    /// only, such as a child without TV time: then the item, and its notification, still wait for one.
    nonisolated private static func isSettled(_ status: Int, _ code: String, on side: ServerSide) -> Bool {
        let settled: Set = ["already_decided", "already_answered", "tv_on", "tv_open", "not_asking", "child_archived"]
        return status == 404 || (status == 409 && (side == .old || settled.contains(code)))
    }

    /// The idempotency key is stable per phone session, item and decision, so a
    /// retried request, or the same notification action delivered twice, replays the
    /// first answer. Keys are per household and tied to the caller, so the session id
    /// keeps a second parent's tap on the same item from reusing the first parent's
    /// key (422 `idempotency_key_reused`); that parent gets 409 `already_decided`.
    /// A reject with a reason adds a short hash of it (the body `RejectRequest` sends),
    /// so a retry with an edited reason is a new key, not a reused one with a
    /// different body (also 422).
    nonisolated static func idempotencyKey(session: String, _ id: String, _ decision: ApprovalDecision, reason: String? = nil) -> String {
        let base = "\(session.lowercased()):\(id.lowercased()):\(decision == .approve ? "approve" : "reject")"
        guard decision == .reject, let sent = RejectRequest(reason: reason).sentReason else { return base }
        return "\(base):\(shortHash(sent))"
    }

    /// A time request's answer: one key per phone session, item and choice.
    nonisolated static func answerKey(session: String, _ id: String, _ choice: TimeChoice) -> String {
        "\(session.lowercased()):\(id.lowercased()):answer:\(choice.wire)"
    }

    /// An answer to a TV's question. The server keeps a no such as "Robin has no TV time left" under its key,
    /// so the same tap on a later reminder gets a new one.
    nonisolated static func tvKey(session: String, _ id: String, _ answer: TVAnswer, shown: Date) -> String {
        let tap = "\(answer.action)@\(Int(shown.timeIntervalSince1970))"
        return "\(session.lowercased()):\(id.lowercased()):watch:\(shortHash(tap))"
    }

    nonisolated private static func shortHash(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).prefix(6).map { String(format: "%02x", $0) }.joined()
    }

    /// The session id for the key: stored, else asked of the server.
    private func sessionIdForKey(_ api: any ParentAPI) async throws -> String {
        if let id = store.sessionId { return id }
        let info = try await api.session()
        know(info)
        return info.session.id
    }

    private func decide(_ id: String, version: Int?, decision: ApprovalDecision, reason: String? = nil, choice: TimeChoice? = nil,
                        watch: Watch? = nil, retries: Int) async -> Outcome {
        guard let api, !busy.contains(id) else { return .failed }
        busy.insert(id)
        defer { busy.remove(id) }
        let asked = credential
        let key: String
        do {
            if side == .old {
                // The old server wants one ID per tap, reused across retries of that tap.
                key = UUID().uuidString.lowercased()
            } else {
                let session = try await sessionIdForKey(api)
                key = watch.map { Self.tvKey(session: session, id, $0.answer, shown: $0.shown) }
                    ?? choice.map { Self.answerKey(session: session, id, $0) }
                    ?? Self.idempotencyKey(session: session, id, decision, reason: reason)
            }
        } catch {
            if asked == credential { handle(error) }
            return .failed
        }
        var attempt = 0
        while true {
            do {
                switch (watch, choice, decision) {
                case (let watch?, _, _):
                    try await api.answerTV(question: id, TVAnswerRequest(watch.answer, version: version ?? 1), idempotencyKey: key)
                case (nil, let choice?, _):
                    _ = try await api.answer(id: id, version: version, TimeAnswerRequest(choice: choice.wire), idempotencyKey: key)
                case (nil, nil, .approve):
                    _ = try await api.approve(id: id, version: version, idempotencyKey: key)
                case (nil, nil, .reject):
                    _ = try await api.reject(id: id, version: version, RejectRequest(reason: reason), idempotencyKey: key)
                }
                removeLocally(id)
                errorMessage = nil
                isUnreachable = false
                await refresh()
                return .done
            } catch let error as APIError where error.isRetryable && attempt < retries {
                attempt += 1
                try? await Task.sleep(for: .seconds(2))
            } catch {
                guard asked == credential else { return .failed }
                handle(error)
                // Someone else acted or it was withdrawn; show the truth.
                if case APIError.server(let status, _, let code?) = error, Self.isSettled(status, code, on: side) {
                    removeLocally(id)
                    let explanation = errorMessage
                    await refresh()
                    // Keep saying why the item went, unless the refresh hit a new problem.
                    if errorMessage == nil { errorMessage = explanation }
                    return .alreadyHandled
                }
                return .failed
            }
        }
    }

    private func removeLocally(_ id: String) {
        if approvals.contains(where: { $0.id == id }) {
            approvals.removeAll { $0.id == id }
            pendingCount = max(0, pendingCount - 1)
        }
    }

    /// A notification action. The system has already required Face ID or the
    /// passcode. Transport failures are retried a few times with the same request ID.
    /// The notification is removed once the item is settled either way.
    @discardableResult
    func handleAction(_ decision: ApprovalDecision, push: ApprovalPush) async -> Outcome {
        // A stale push is fine: the server's 409 already_decided says so.
        guard push.event == .pending, !push.isTimeRequest, !push.isTV else { return .failed }
        guard push.side == side else { return await refuseOtherSide(push, title: Self.notSentTitle) }
        guard isSignedIn else {
            await notifier.post(Self.notSentTitle, Self.signInFirst)
            return .failed
        }
        let outcome = await decide(push.approvalId, version: push.version, decision: decision, retries: 2)
        switch outcome {
        case .done:
            await notifier.remove(push.approvalId)
        case .alreadyHandled:
            await notifier.remove(push.approvalId)
            await notifier.post(Self.alreadyHandledTitle, errorMessage ?? "Someone already dealt with this one.")
        case .failed:
            await notifier.post(Self.notSentTitle, errorMessage ?? "Try again in \(AppName.text).")
        }
        return outcome
    }

    /// A TIME_REQUEST action: answers once (`POST /api/inbox/{id}/answer`), retrying a lost
    /// response with the same key, and says what happened.
    @discardableResult
    func handleTimeAction(_ choice: TimeChoice, push: ApprovalPush) async -> Outcome {
        guard push.event == .pending, push.isTimeRequest else { return .failed }
        guard push.side == side else { return await refuseOtherSide(push, title: Self.timeNotSentTitle) }
        guard isSignedIn else {
            await notifier.post(Self.timeNotSentTitle, Self.signInFirst)
            return .failed
        }
        let outcome = await decide(push.approvalId, version: push.version, decision: choice == .no ? .reject : .approve, choice: choice, retries: 2)
        await say(outcome, of: push)
        return outcome
    }

    /// "Who's watching?", answered with a button. The same as for a time request.
    @discardableResult
    func handleTVAction(_ answer: TVAnswer, push: ApprovalPush, shown: Date) async -> Outcome {
        guard push.event == .pending, push.isTV else { return .failed }
        guard push.side == side else { return await refuseOtherSide(push, title: Self.timeNotSentTitle) }
        guard isSignedIn else {
            await notifier.post(Self.timeNotSentTitle, Self.signInFirst)
            return .failed
        }
        let outcome = await decide(push.approvalId, version: push.version, decision: .approve, watch: Watch(answer: answer, shown: shown), retries: 2)
        await say(outcome, of: push)
        return outcome
    }

    /// What became of an answer that was given with a button.
    private func say(_ outcome: Outcome, of push: ApprovalPush) async {
        switch outcome {
        case .done:
            await notifier.remove(push.approvalId)
        case .alreadyHandled:
            await notifier.remove(push.approvalId)
            await notifier.post(Self.alreadyHandledTitle, errorMessage ?? "Someone already answered.")
        case .failed:
            await notifier.post(Self.timeNotSentTitle, errorMessage ?? "Try again in \(AppName.text).")
        }
    }

    /// A notification from before the phone changed sides. Deciding there would change nothing here.
    private func refuseOtherSide(_ push: ApprovalPush, title: String) async -> Outcome {
        await notifier.remove(push.approvalId)
        await notifier.post(title, "This came from the \(push.side.rawValue) \(AppName.text), which this phone doesn't use now. Open \(AppName.text) to see what's waiting.")
        return .failed
    }

    static let timeNotSentTitle = "Answer not sent"
    private static let signInFirst = "Sign in to \(AppName.text) on this phone first."
    static let notSentTitle = "Approval not sent"
    static let alreadyHandledTitle = "Already handled"

    /// `approval.resolved`: the item left the inbox elsewhere. Drop its delivered
    /// notification (so a stale Approve/Reject can't be tapped later) and set the
    /// badge from the payload, before any network call. The caller refreshes after.
    func handleResolvedPush(_ push: ApprovalPush) async {
        guard push.event == .resolved else { return }
        await notifier.remove(push.approvalId)
        guard push.side == side else { return }
        removeLocally(push.approvalId)
        if let count = push.pendingCount {
            pendingCount = max(0, count)
            await notifier.setBadge(pendingCount)
        }
    }

    // MARK: Push

    func didReceivePushToken(_ token: Data) async {
        pushToken = token.hexString
        await registerPushTokenIfNeeded()
    }

    private func registerPushTokenIfNeeded() async {
        guard let api, let pushToken, pushToken != registeredPushToken else { return }
        let asked = credential
        do {
            try await api.registerPushToken(PushTokenRequest(token: pushToken, environment: .current, appEndsAt: AppEnd.current))
            if asked == credential { registeredPushToken = pushToken }
        } catch {
            // Not fatal: the inbox still works by pull to refresh. Retried at next launch.
            if asked == credential, case APIError.server(401, _, _) = error { handle(error) }
        }
    }

    // MARK: Errors

    private func handle(_ error: Error, signingIn: Bool = false) {
        isUnreachable = false
        switch error {
        case let failure as PhoneSignIn.Failure:
            errorMessage = failure.message
        case APIError.transport:
            isUnreachable = true
            // While connecting it isn't known yet whether that's a server at home.
            errorMessage = signingIn ? "Can't reach \(AppName.text) at that address." : side.unreachableMessage
        case APIError.server(401, _, _) where signingIn:
            // The code was used, too late, or for another sign-in.
            errorMessage = PhoneSignIn.Failure.refused("sign_in_failed").message
        // Only the server's own word signs the phone out, not an error page with the same status.
        case APIError.server(401, _, "unauthorized"):
            // An adult revoked this phone (or its session ended). Make it stick on the old server: no
            // automatic re-mint from the web sign-in until a parent turns it on again here.
            let side = self.side
            if side == .old { store.webHandoffOff = true }
            clearSession(on: side)
            errorMessage = side == .old ? "This phone was signed out of notifications. Turn them back on here." : "This phone was signed out. Sign in again."
        case APIError.server(let status, let message, _?) where status < 500:
            errorMessage = message
        case APIError.server:
            errorMessage = "\(AppName.text) had a problem. Try again in a moment."
        default:
            errorMessage = error.localizedDescription
        }
    }
}
