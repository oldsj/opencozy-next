import FamilyControls
import SwiftUI
import UserNotifications

/// Whether the parent area is open and unlocked. Lives above the sheet (in
/// `RootView`), not in the sheet's own `@State`, so a sheet that gets rebuilt or
/// re-presented doesn't throw away the unlock. It locks when the parent taps Done,
/// when the app goes to the background (the camera or permission prompts only make
/// it inactive), and by itself `reopenGrace` after unlocking, also while it is shown:
/// next to another app the scene never reaches the background.
@MainActor
@Observable
final class ParentGate {
    static let reopenGrace: TimeInterval = 5 * 60

    var isPresented = false
    private(set) var unlockedAt: Date?
    /// Apple's app picker, the scanner or the code entry is open, or a pairing is on its way. The
    /// page waits for that and locks right after it.
    @ObservationIgnored var isChoosing = false
    @ObservationIgnored private let now: () -> Date

    init(now: @escaping () -> Date = Date.init) { self.now = now }

    var isUnlocked: Bool { unlockedAt != nil }

    func open() {
        isChoosing = false // whatever was open went with the sheet
        lockIfDue()
        isPresented = true
    }

    /// Also when the clock was set back meanwhile.
    func lockIfDue() {
        guard let unlockedAt, !isChoosing else { return }
        if !(0...Self.reopenGrace).contains(now().timeIntervalSince(unlockedAt)) { lock() }
    }

    func unlock() { unlockedAt = now() }

    /// Done: close and lock.
    func close() {
        lock()
        isPresented = false
    }

    func lock() {
        unlockedAt = nil
        isChoosing = false
    }

    func scenePhaseChanged(_ phase: ScenePhase) {
        if phase == .background { lock() }
    }
}

/// Presents PIN creation on first use, then PIN entry, then the setup screen.
struct ParentGateView: View {
    @Environment(ParentGate.self) private var gate
    @State private var pinIsSet = ParentPIN().isSet

    var body: some View {
        NavigationStack {
            Group {
                if gate.isUnlocked {
                    ParentSetupView()
                } else if pinIsSet {
                    PINEntryView { gate.unlock() }
                } else {
                    PINCreateView {
                        pinIsSet = true
                        gate.unlock()
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { gate.close() }
                }
            }
        }
        // Only Done closes it (and locks); no swipe or tap-outside dismissal.
        .interactiveDismissDisabled()
        .task(id: gate.isUnlocked) {
            while gate.isUnlocked, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                gate.lockIfDue()
            }
        }
    }
}

struct PINEntryView: View {
    var onSuccess: () -> Void
    @State private var pin = ""
    @State private var wrong = false
    @State private var lockedUntil: Date? = ParentPIN().throttle.lockedUntil

    var body: some View {
        Form {
            Section {
                SecureField("Parent PIN", text: $pin)
                    .keyboardType(.numberPad)
                    .textContentType(.password)
                    .onSubmit(check)
                Button("Unlock", action: check)
                    .disabled(pin.isEmpty)
            } footer: {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    if let lockedUntil, lockedUntil > context.date {
                        Text("Too many attempts. Try again \(lockedUntil, format: .relative(presentation: .named)).")
                    } else if wrong {
                        Text("Wrong PIN.").foregroundStyle(.red)
                    }
                }
            }
        }
        .navigationTitle("Parent")
    }

    private func check() {
        switch ParentPIN().attempt(pin) {
        case .success:
            onSuccess()
        case .wrong(let until):
            wrong = true
            lockedUntil = until
        case .throttled(let until):
            lockedUntil = until
        }
        pin = ""
    }
}

struct PINCreateView: View {
    var onCreated: () -> Void
    @State private var pin = ""
    @State private var confirm = ""
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                SecureField("New PIN (4–8 digits)", text: $pin).keyboardType(.numberPad)
                SecureField("Confirm PIN", text: $confirm).keyboardType(.numberPad)
            } header: {
                Text("Create a parent PIN")
            } footer: {
                Text(error ?? "The PIN keeps \(AppName.text)'s settings away from kids. It's stored only on this device.")
                    .foregroundStyle(error == nil ? Color.secondary : .red)
            }
            Button("Save PIN") {
                guard ParentPIN.isValid(pin) else { error = "Use 4 to 8 digits."; return }
                guard pin == confirm else { error = "The PINs don't match."; return }
                if ParentPIN().set(pin) { onCreated() } else { error = "Couldn't save the PIN." }
            }
        }
        .navigationTitle("Parent")
    }
}

/// While the device is paired with both servers: which one it uses, and changing that by hand.
private struct ServerSection: View {
    @Environment(AppModel.self) private var model
    let other: AppConfig
    @State private var confirming = false
    @State private var changing = false

    var body: some View {
        Section {
            LabeledContent("In use", value: "\(model.side.rawValue.capitalized) (\(model.config.baseURL?.host() ?? ""))")
            Button("Use the \(other.side.rawValue) \(AppName.text)…") { confirming = true }
                .disabled(changing)
                .confirmationDialog("Use the \(other.side.rawValue) \(AppName.text) now?", isPresented: $confirming, titleVisibility: .visible) {
                    Button("Use the \(other.side.rawValue) one") {
                        changing = true
                        Task {
                            await model.follow(other.side)
                            changing = false
                        }
                    }
                } message: {
                    Text("The two don't share points or screen time.")
                }
        } header: {
            Text("Old and new \(AppName.text)")
        } footer: {
            Text("This device changes by itself when the new \(AppName.text) starts. Change it here only if it doesn't.")
        }
    }
}

/// How the ways to lock again are doing on this device: what iOS still holds of them, and what each did last.
private struct LockNotesRows: View {
    @Environment(AppModel.self) private var model
    @State private var held = (rounds: 0, window: 0)
    @State private var mayNotify = true
    @State private var notes: [LockNote] = []

    var body: some View {
        LabeledContent("Lock schedules at iOS", value: "\(held.rounds) hourly, \(held.window) for iPad time")
            .task(id: model.lastSync) {
                held = model.lock.held
                notes = model.lock.store.lockNotes
                mayNotify = await UNUserNotificationCenter.current().notificationSettings().showsNotices
            }
        if !mayNotify { Text("Without notifications, one of the ways to lock is missing.").font(.footnote) }
        DisclosureGroup("What the lock did") {
            if notes.isEmpty { Text("Nothing yet") }
            ForEach(Array(notes.enumerated()), id: \.offset) { _, note in
                LabeledContent(note.at.formatted(.dateTime.weekday().hour().minute().second()), value: note.words)
            }
        }
        .font(.footnote)
    }
}

private extension LockNote {
    var words: String { [by.words, call?.words].compactMap(\.self).joined(separator: " ") + ": " + did.words }
}

private extension LockNote.Caller {
    var words: String {
        switch self {
        case .app: AppName.text
        case .window: "Schedule"
        case .backstop: "Second schedule"
        case .use: "App watch"
        case .round: "Hourly round"
        case .notice: "Notification"
        case .shieldButton: "One more minute"
        }
    }
}

private extension ScreenTimeLock.Call {
    var words: String {
        switch self {
        case .start: "started"
        case .warning: "nearly over"
        case .end: "ended"
        case .use: "saw use"
        }
    }
}

private extension LockNote.Did {
    var words: String {
        switch self {
        case .locked: "locked"
        case .alreadyLocked: "was locked"
        case .leftOpen: "left open"
        case .opened: "opened"
        case .tried: "tried to lock"
        }
    }
}

private extension UNNotificationSettings {
    /// iOS runs the notification extension only for what it may show somewhere.
    var showsNotices: Bool {
        [.authorized, .provisional].contains(authorizationStatus) && [alertSetting, lockScreenSetting, notificationCenterSetting].contains(.enabled)
    }
}

struct ParentSetupView: View {
    @Environment(AppModel.self) private var model
    @Environment(ParentGate.self) private var gate
    @State private var selection = FamilyActivitySelection(includeEntireCategory: true)
    @State private var showingPicker = false
    @State private var allowed = FamilyActivitySelection()
    @State private var showingAllowedPicker = false
    @State private var newPIN = ""
    @State private var selectionError: String?
    @State private var selfTestResult: String?
    @State private var selfTesting = false
    @State private var pairing = PairingFlow()
    @State private var openError: String?
    @State private var opening = false

    var body: some View {
        Form {
            openSection
            PairingSection(flow: pairing)
            if let other = model.otherConfig { ServerSection(other: other) }
            selectionSection
            statusSection
            pinSection
        }
        .navigationTitle("Parent setup")
        .pairingPresentation(pairing, model: model)
        .onChange(of: showingPicker || showingAllowedPicker || pairing.sheet != nil || pairing.working, initial: true) { _, choosing in
            gate.isChoosing = choosing
        }
        .onAppear {
            selection = model.lock.selection ?? FamilyActivitySelection(includeEntireCategory: true)
            allowed = model.lock.alwaysAllowedSelection
        }
        .familyActivityPicker(isPresented: $showingPicker, selection: $selection)
        .onChange(of: showingPicker) { _, showing in
            if !showing { Task { selectionError = await model.saveSelection(selection) } }
        }
        .familyActivityPicker(headerText: "Pick Messages, FaceTime, Phone and Contacts", isPresented: $showingAllowedPicker, selection: $allowed)
        .onChange(of: showingAllowedPicker) { _, showing in
            if !showing { Task { selectionError = await model.saveAlwaysAllowed(allowed) } }
        }
    }

    /// For a parent beside the device, also without internet. Only here, behind the PIN.
    private var openSection: some View {
        Section {
            if let until = model.openedByParentUntil {
                // In the button's place, so that a second tap doesn't lock again.
                Label("Open until \(time(until))", systemImage: "lock.open")
                Button("Lock now") {
                    model.closeForParent()
                    openError = nil
                    announceLock()
                }
            } else {
                Button(opening ? "Opening…" : "Open for 30 minutes") {
                    opening = true
                    Task {
                        let problem = await model.openForParent()
                        opening = false
                        openError = problem
                        announceLock(problem)
                    }
                }
                .disabled(opening || model.openingNeeds != nil)
            }
        } header: {
            Text("Open the locked apps")
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if let openError { Text(openError).foregroundStyle(.red) }
                if let needs = model.openingNeeds {
                    Text(needs)
                } else if model.openedByParentUntil != nil {
                    Text("The apps lock again by themselves, also without internet. Giving or ending time in \(AppName.text) doesn't change these 30 minutes.")
                    if let own = model.childsTimeUntil {
                        Text("Lock now ends only these 30 minutes. The child's own time runs until \(time(own)).")
                    }
                } else {
                    if let own = model.childsTimeUntil {
                        Text(model.lockOutcome == .shielded
                            ? "The child has time until \(time(own)), but this device couldn't set when to lock again. It stays locked and tries again by itself."
                            : "The child's own time is running, so the apps are open until \(time(own)).")
                    }
                    Text("Works without internet. The apps lock again by themselves. It takes nothing from the child's time. Parents see it in \(AppName.text) under Devices while it is open. The child's history doesn't show it.")
                }
            }
        }
    }

    private func time(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }

    /// The row that was tapped is gone, so VoiceOver has to say what happened.
    private func announceLock(_ problem: String? = nil) {
        let says = problem ?? (model.lockOutcome == .shielded ? "Locked" : nil)
            ?? model.openedByParentUntil.map { "Open until \(time($0))" }
            ?? model.childsTimeUntil.map { "The child's own time runs until \(time($0))" } ?? "Locked"
        AccessibilityNotification.Announcement(says).post()
    }

    private var selectionSection: some View {
        Section {
            Button("Choose apps to lock…") { showingPicker = true }
            LabeledContent("Apps", value: "\(selection.applicationTokens.count)")
            LabeledContent("Categories", value: "\(selection.categoryTokens.count)")
            Button("Always allowed…") { showingAllowedPicker = true }
            ForEach(Array(allowed.applicationTokens), id: \.self) { token in
                Label(token).labelStyle(.titleAndIcon)
            }
        } header: {
            Text("Locked apps")
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if let selectionError { Text(selectionError).foregroundStyle(.red) }
                if model.lock.store.tokensVoid {
                    Text("The Screen Time permission was gone for a while, so these apps may not lock any more. Choose them again.").foregroundStyle(.red)
                }
                Text(CommunicationApps.pickerNote)
                Text("To make sure, add Messages, FaceTime, Phone and Contacts under Always allowed: they're never locked, even inside a locked category.")
                Text("These apps stay locked except while screen time is running. Don't include \(AppName.text) itself, or a category that contains it.")
                Text("Websites are never locked here, so browsers stay open for school and Wikipedia. Add Safari and Chrome under Always allowed. Websites picked here are ignored.")
            }
        }
    }

    /// The household's blocked websites from the last sync (Manage → Devices).
    private var webFilterDescription: String {
        guard let lists = model.lock.store.webFilterLists else { return "Not synced yet" }
        let all = WebFilterPlan.plan(lists, windowOpen: false)
        if all.domains.isEmpty { return "None" }
        let summary = "\(lists.gamePortals.count) always, \(lists.games.count) games outside screen time"
        return all.dropped > 0 ? summary + " (\(all.dropped) over Apple's limit of \(WebFilterPlan.maxDomains) not blocked)" : summary
    }

    private var statusSection: some View {
        Section("Status") {
            if let problem = model.sharedStorageProblem {
                Label(problem, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red)
            }
            LabeledContent("Screen Time permission", value: model.authorizationStatus == .approved ? "Approved" : "Not approved")
            if model.authorizationStatus != .approved {
                Button("Request permission") { Task { await model.requestAuthorization() } }
            }
            LabeledContent("Shield", value: shieldDescription)
            LabeledContent("Blocked websites", value: webFilterDescription)
            if let lastSync = model.lastSync {
                LabeledContent("Last sync", value: lastSync.formatted(date: .omitted, time: .standard))
            }
            Button("Sync now") { Task { await model.refresh() } }
            Button {
                selfTesting = true
                Task {
                    selfTestResult = await model.runSelfTest()
                    selfTesting = false
                }
            } label: {
                if selfTesting { ProgressView() } else { Text("Test the lock extension") }
            }
            .disabled(selfTesting || model.authorizationStatus != .approved)
            if let selfTestResult { Text(selfTestResult).font(.footnote) }
            LockNotesRows()
        }
    }

    private var pinSection: some View {
        Section("Parent PIN") {
            SecureField("New PIN (4–8 digits)", text: $newPIN).keyboardType(.numberPad)
            Button("Change PIN") {
                if ParentPIN().set(newPIN) { newPIN = "" }
            }
            .disabled(!ParentPIN.isValid(newPIN))
        }
    }

    private var shieldDescription: String {
        switch model.lockOutcome {
        case .shielded: model.lock.needsApps ? "Choose the apps again" : "Locked"
        case .unlocked(let until): "Unlocked until \(until.formatted(date: .omitted, time: .shortened))"
        case .noSelection: "No apps chosen"
        case nil: "Unknown"
        }
    }
}
