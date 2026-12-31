import AuthenticationServices
import SwiftUI
import UIKit

/// Parent phone root: the OpenCozy web app (inbox, manage, everything), signed in as the adult. On
/// the new server this phone signs in natively, and the web view gets its session from that. On the
/// old one the web app has its own sign-in, and this phone's session, for notifications, follows it.
struct ParentRootView: View {
    @Environment(ParentModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if let origin = model.origin {
                let needsSignIn = model.side == .new && !model.isSignedIn
                ParentHomeView(origin: origin, side: model.side, needsSignIn: needsSignIn)
                    .id("\(model.side) \(origin) \(needsSignIn)")
            } else {
                NavigationStack { ParentConnectView() }
            }
        }
        // At launch too (the phase is already active then): picks up an adult's
        // revoke of this phone straight away, not at the next foreground.
        .task { await model.refresh() }
        .onChange(of: scenePhase) { _, phase in
            // Keeps the badge and delivered notifications in step with the inbox.
            if phase == .active { Task { await model.refresh() } }
        }
    }
}

/// Which OpenCozy server: on the first run, and for the new server beside the old one.
struct ParentConnectView: View {
    @Environment(ParentModel.self) private var model
    @Environment(RoleStore.self) private var roles
    @Environment(\.webAuthenticationSession) private var sheet
    /// Set when the phone already uses the old server.
    var onAdded: (() -> Void)?
    @State private var server = ""
    @State private var phoneName = ""
    @State private var error: String?
    @State private var working = false

    var body: some View {
        Form {
            Section {
                TextField("https://opencozy.example.org", text: $server)
                    .textContentType(.URL).keyboardType(.URL)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .onSubmit(connect)
            } header: {
                Text("\(AppName.text) address")
            } footer: {
                if let error { Text(error).foregroundStyle(.red) }
            }
            PhoneNameSection(name: $phoneName)
            Section {
                Button(action: connect) {
                    HStack { Text("Continue"); if working { Spacer(); ProgressView() } }
                }
                .disabled(server.isEmpty || working)
            }
            if onAdded == nil {
                Section {
                    Button("This is a child's device instead") { roles.role = nil }
                }
            }
        }
        .navigationTitle(onAdded == nil ? AppName.text : "New \(AppName.text)")
    }

    private func connect() {
        working = true
        Task {
            model.phoneName = phoneName
            if await model.connect(server, sheet: sheet.signIn) {
                if model.isSignedIn { AppDelegate.registerForPush() }
                onAdded?()
            }
            error = model.errorMessage
            working = false
        }
    }
}

/// Signed out of the new server: signing in again.
struct ParentSignInView: View {
    @Environment(ParentModel.self) private var model
    @Environment(\.webAuthenticationSession) private var sheet
    let origin: URL
    @State private var phoneName = ""
    @State private var working = false

    var body: some View {
        Form {
            PhoneNameSection(name: $phoneName)
            Section {
                Button {
                    working = true
                    Task {
                        model.phoneName = phoneName
                        if await model.signIn(at: origin, sheet: sheet.signIn) { AppDelegate.registerForPush() }
                        working = false
                    }
                } label: {
                    HStack { Text("Sign in with Google"); if working { Spacer(); ProgressView() } }
                }
                .disabled(working)
            } footer: {
                if let error = model.errorMessage { Text(error).foregroundStyle(.red) }
            }
            if let other = model.otherSide {
                Section { Button("Use the \(other.rawValue) \(AppName.text)") { Task { await model.follow(other) } } }
            }
            Section { Button("Change server") { Task { await model.disconnect() } } }
        }
        .navigationTitle(origin.host() ?? AppName.text)
    }
}

private struct PhoneNameSection: View {
    @Environment(ParentModel.self) private var model
    @Binding var name: String

    var body: some View {
        Section {
            TextField("Phone name", text: $name)
        } header: {
            Text("Phone name")
        } footer: {
            Text("What \(AppName.text) calls this phone under Manage → Devices.")
        }
        .onAppear { if name.isEmpty { name = model.phoneName } }
    }
}

/// Keep the same shell in one stack as the system moves or hides the toolbar.
struct ParentHomeView: View {
    @Environment(ParentModel.self) private var model
    @Environment(RoleStore.self) private var roles
    @Environment(\.webAuthenticationSession) private var sheet
    let origin: URL
    let side: ServerSide
    let needsSignIn: Bool
    @Environment(\.horizontalSizeClass) private var width
    @State private var showingMore = false
    @State private var shell: WebShell?
    /// New server only: the web view's session, made from this phone's.
    @State private var session: WebSession?
    @State private var showingNotifications = false
    @State private var addingNew = false
    @State private var confirmingChange = false
    @State private var note: String?

    /// The inbox is a parent phone's home.
    private var home: URL { origin.appending(path: side == .new ? "inbox" : "manage/inbox") }

    private enum Bar: Equatable {
        case fallback
        case toolbar(Int)
        case rail
    }

    /// What the page has to hear, and which page it is.
    private struct Answer: Equatable {
        let bar: Bar
        let page: Int
    }

    private var bar: Bar {
        guard session == nil || session?.state == .signedIn,
              let shell, shell.state == .ready, let page = shell.navigation else { return .fallback }
        return width == .regular && page.rail ? .rail : .toolbar(page.count)
    }

    var body: some View {
        NavigationStack {
            Group {
                if needsSignIn { ParentSignInView(origin: origin) } else { content }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden()
            .toolbarVisibility(bar == .rail ? .hidden : .visible, for: .navigationBar)
            .toolbar { controls }
        }
        .onChange(of: Answer(bar: bar, page: shell?.pagesGone ?? 0)) { _, next in
            // Acknowledge the page only after it has announced its own controls.
            switch next.bar {
            case .fallback: break
            case .toolbar: shell?.send(.toolbar)
            case .rail: shell?.send(.rail)
            }
        }
        .confirmationDialog("More", isPresented: $showingMore) { moreActions }
        .confirmationDialog("Use the \(side.other.rawValue) \(AppName.text) now?", isPresented: $confirmingChange, titleVisibility: .visible) {
            Button("Use the \(side.other.rawValue) one") { Task { await model.follow(side.other) } }
        } message: {
            Text("This phone changes by itself when the new \(AppName.text) starts. The two don't share points or screen time.")
        }
        .sheet(isPresented: $showingNotifications) {
            NavigationStack { ParentNotificationsView(turnOn: handOff) }
        }
        .sheet(isPresented: $addingNew) {
            NavigationStack {
                ParentConnectView {
                    addingNew = false
                    if model.otherSide == .new { note = "Signed in to the new \(AppName.text). This phone changes to it when it starts." }
                }
            }
        }
        .alert(note ?? "", isPresented: Binding { note != nil } set: { if !$0 { note = nil } }) { Button("OK") {} }
        .task { if !needsSignIn, shell == nil { await start() } }
    }

    @ViewBuilder
    private var content: some View {
        switch session?.state {
        case nil, .signedIn:
            if let shell { WebShellView(shell: shell) } else { ProgressView() }
        case .idle, .signingIn:
            ProgressView()
        case .unreachable:
            UnreachableView(side: side) { Task { await session?.signIn(userInitiated: true) } }
        case .failed(let message):
            ContentUnavailableView {
                Label("Can't open \(AppName.text)", systemImage: "exclamationmark.triangle")
            } description: {
                Text(message)
            } actions: {
                Button("Try again") { Task { await session?.signIn(userInitiated: true) } }.buttonStyle(.borderedProminent)
            }
        }
    }

    private func start() async {
        // Wipe web data a kid session (or another server) left behind first.
        await WebDataGate.shared.prepare(for: .parent(origin: model.webDataOwner ?? origin))
        let made = WebShell(origin: origin, side: side)
        made.onMessage = { [weak made, notifications = $showingNotifications, more = $showingMore] message in
            guard made?.navigation != nil else { return }
            switch message {
            case .openNotifications: notifications.wrappedValue = true
            case .openMore: more.wrappedValue = true
            case .screenTimeChanged, .navigation: break
            }
        }
        shell = made
        switch side {
        case .old:
            var watcher = WebSignInWatcher(origin: origin)
            made.onURLChange = { [model] url in
                guard watcher.shouldTry(after: url), !model.isSignedIn else { return }
                Task { await handOff() }
            }
            // Signed out, it offers the web app's own sign-in.
            made.load(home)
        case .new:
            await startSession(made)
        }
    }

    /// The new server: the web view never signs in itself.
    private func startSession(_ made: WebShell) async {
        /// The page to open once the web view is signed in.
        final class Next { var page: URL? }
        let next = Next()
        let session = WebSession(loopMessage: WebSession.parentLoopMessage, exchange: { [weak made, model, home] in
            await made?.signIn(with: try await model.webSession())
            defer { next.page = nil }
            return next.page ?? home
        }, load: { [weak made] in made?.load($0) })
        made.onSignedOut = { [weak session, origin] page in
            next.page = WebPolicy.next(in: page, origin: origin)
            Task { await session?.signIn() }
        }
        made.onSignIn = { [weak session, model, origin, sheet] page in
            Task {
                if await model.signIn(at: origin, sheet: sheet.signIn) {
                    next.page = WebPolicy.next(in: page, origin: origin)
                    await session?.signIn(userInitiated: true)
                } else {
                    note = model.errorMessage
                }
            }
        }
        self.session = session
        await session.signIn()
    }

    /// The old server: after the web sign-in, mint this phone's notification session from the
    /// web cookie, natively: no second sign-in, and the token never enters the page.
    @discardableResult
    private func handOff() async -> ParentModel.WebHandoff {
        let result = await model.enableFromWebSession(deviceName: model.phoneName) { name in
            guard let shell, let cookie = WebCookies.parentHeader(await shell.cookies(), url: origin.appending(path: "api/parent-sessions")) else {
                return nil
            }
            return try await ParentSessionMint.send(ParentSessionMint.request(origin: origin, cookie: cookie, deviceName: name))
        }
        if result == .enabled { AppDelegate.registerForPush() }
        return result
    }

    @ToolbarContentBuilder
    private var controls: some ToolbarContent {
        if case .toolbar(let count) = bar {
            ToolbarItem(placement: .topBarLeading) {
                Button { shell?.send(.openInbox) } label: {
                    Image(systemName: "tray")
                        .overlay(alignment: .topTrailing) {
                            if count > 0 {
                                Text(count > 99 ? "99+" : String(count))
                                    .font(.caption2.bold())
                                    .dynamicTypeSize(...DynamicTypeSize.large)
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 4)
                                    .frame(minWidth: 16, minHeight: 16)
                                    .background(.red, in: Capsule())
                                    .fixedSize()
                                    .offset(x: 9, y: -7)
                            }
                        }
                }
                .accessibilityLabel("Inbox")
                .accessibilityValue(count > 0 ? "\(count) waiting" : "") // 0 also stands for not known yet
            }
            ToolbarItem(placement: .topBarLeading) {
                Button("Menu", systemImage: "line.3.horizontal") { shell?.send(.openMenu) }
            }
        }
        if bar != .rail {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Notifications", systemImage: model.isSignedIn ? "bell.badge" : "bell.slash") {
                    showingNotifications = true
                }
                .accessibilityLabel(model.isSignedIn ? "Notifications on" : "Turn on notifications")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("More", systemImage: "ellipsis.circle") { showingMore = true }
            }
        }
    }

    @ViewBuilder
    private var moreActions: some View {
        if let shell { Button("Reload", systemImage: "arrow.clockwise") { shell.reload() } }
        if side == .old, !model.isSignedIn(on: .new) {
            Button("Connect the new \(AppName.text)…", systemImage: "plus") { addingNew = true }
        }
        if let other = model.otherSide {
            Button("Use the \(other.rawValue) \(AppName.text)…", systemImage: "arrow.left.arrow.right") { confirmingChange = true }
        }
        Button("Change server", systemImage: "server.rack") { Task { await model.disconnect() } }
        Button("This is a child's device", systemImage: "figure.child") {
            Task {
                await model.disconnect()
                roles.role = nil
            }
        }
    }
}

/// This phone's own parent session, which push and lock-screen Approve/Reject need.
struct ParentNotificationsView: View {
    @Environment(ParentModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.webAuthenticationSession) private var sheet
    /// Old server only: asks for this phone's session with the web view's sign-in.
    var turnOn: () async -> ParentModel.WebHandoff
    @State private var working = false
    @State private var problem: String?

    var body: some View {
        Form {
            if model.isSignedIn { signedIn } else { signedOut }
            if let error = problem ?? model.errorMessage {
                Label(error, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            }
        }
        .navigationTitle("Notifications")
        .toolbar {
            ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
        }
    }

    @ViewBuilder
    private var signedIn: some View {
        Section {
            if let household = model.household { LabeledContent("Household", value: household.name) }
            if let session = model.session {
                LabeledContent("This phone", value: session.name)
                LabeledContent("Session expires") { Text(session.expiresAt, format: .dateTime.day().month().year()) }
            }
            Button("Turn on notifications") { AppDelegate.registerForPush() }
        } footer: {
            if model.side == .new {
                Text("Tap a notification to open \(AppName.text). You can approve or reject chores and routines in the app.")
            } else {
                Text("New chores and routines to approve arrive here. Approve or reject from the notification; Face ID or the passcode is needed first.")
            }
        }
        switch model.side {
        case .old:
            Section {
                Button("Stop notifications", role: .destructive) { Task { await model.stopNotifications() } }
            } footer: {
                Text("Removes this phone's notification session. It doesn't sign you out of the web app, and signing in there again won't turn notifications back on. Turn them on here instead.")
            }
        case .new:
            Section {
                Button {
                    guard let origin = model.origin else { return }
                    working = true
                    Task {
                        if await model.signIn(at: origin, sheet: sheet.signIn) { AppDelegate.registerForPush() }
                        working = false
                    }
                } label: {
                    HStack { Text("Sign in again"); if working { Spacer(); ProgressView() } }
                }
                .disabled(working)
            } footer: {
                Text("Starts a new session on this phone, before this one expires.")
            }
            Section {
                Button("Sign out", role: .destructive) {
                    dismiss()
                    Task { await model.signOut() }
                }
            } footer: {
                Text("Signs this phone out of \(AppName.text). It gets no more notifications.")
            }
        }
    }

    @ViewBuilder
    private var signedOut: some View {
        if model.side == .new {
            Text("Sign in to \(AppName.text) to turn on notifications.")
        } else {
            turnOnSection
        }
    }

    private var turnOnSection: some View {
        Section {
            Button {
                working = true
                Task {
                    model.allowNotifications()
                    problem = switch await turnOn() {
                    case .enabled, .skipped: nil
                    case .notSignedIn: "Sign in to \(AppName.text) on the page first."
                    case .failed: "That didn't work. Try again in a moment."
                    }
                    working = false
                }
            } label: {
                HStack { Text("Turn on notifications"); if working { Spacer(); ProgressView() } }
            }
            .disabled(working)
        } footer: {
            Text("Notifications turn on by themselves when you sign in to \(AppName.text) in the app, unless you stopped them.")
        }
    }
}
