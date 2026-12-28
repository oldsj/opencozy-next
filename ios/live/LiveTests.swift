import XCTest

/// The real app, driven by its own screens, against an old and a new server on this machine:
/// `run.sh`. It reads the lock where a parent reads it, under Status in Parent setup.
@MainActor
final class LiveTests: XCTestCase {
    private let pin = "2468"
    private lazy var app = XCUIApplication()
    private lazy var system = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    func testLocksAndUnlocksWithBothServers() async throws {
        continueAfterFailure = false
        app.launch()
        try await allow()
        try openParentSetup()
        try await chooseApps()

        // The old server alone.
        try await pair("old")
        try await expect(locked: true, "old, no time")
        try await runs(on: "old")

        // The new one beside it. Nothing changes until it says that it has started.
        try await server("old", "minutes", 45)
        try await pair("new")
        try await expect(locked: false, "new one known, not started")
        try await server("new", "started", true)
        try await expect(locked: true, "the new one has started, and has no time")
        try await runs(on: "new")

        // A parent ends the time. The iPad says that it is locked, about that window and once.
        try await server("new", "minutes", 45)
        try await expect(locked: false, "new, 45 minutes")
        try await server("new", "end")
        try await expect(locked: true, "ended by a parent")
        let confirmed = try await server("new", "confirmed") as? [String]
        XCTAssertEqual(confirmed?.count, 1)
        let banked = try await server("new", "banked", as: Double.self)
        XCTAssertTrue((40 * 60...45 * 60).contains(banked), "\(banked) seconds came back, once")

        // A parent removes the iPad while time is running. Paired again, it has that time.
        try await server("new", "minutes", 30)
        try await expect(locked: false, "new, 30 minutes")
        try await server("new", "remove")
        try await expect(locked: true, "removed by a parent")
        try await pair("new")
        try await expect(locked: false, "paired again")

        // The way back.
        try await server("new", "started", false)
        try await expect(locked: false, "back with the old one, which still has time")

        // Whether a simulator runs the extension that locks while the app is closed. A real iPad has to.
        try find(app.buttons["Test the lock extension"]).tap()
        try await Task.sleep(for: .seconds(12))
        picture("extension")
    }

    /// Time given and taken, other people's pages in between, and the server's own refusal.
    private func runs(on side: String) async throws {
        try await server(side, "minutes", 45)
        try await expect(locked: false, "\(side), 45 minutes")
        for page in try await server(side, "pages", as: [String].self) {
            try await server(side, "instead", page)
            try await expect(locked: false, "\(side), \(page)")
        }
        try await server(side, "instead")
        try await server(side, "refuse", true)
        try await expect(locked: true, "\(side) refuses this iPad")
        try await server(side, "refuse", false)
        try await expect(locked: false, "\(side) knows it again")
        try await server(side, "minutes")
        try await expect(locked: true, "\(side), no time")
    }

    // MARK: The app's screens

    /// Picks the child's side and allows Screen Time, as an individual: a simulator has no child account.
    private func allow() async throws {
        app.buttons.containing(NSPredicate(format: "label CONTAINS 'child'")).firstMatch.tap()
        let ask = app.buttons["Ask a parent to approve"]
        guard ask.waitForExistence(timeout: 5) else { return } // allowed in an earlier run
        ask.tap()
        for button in ["Continue", "Allow with Passcode"] {
            XCTAssertTrue(system.buttons[button].waitForExistence(timeout: 15), button)
            system.buttons[button].tap()
        }
        XCTAssertTrue(system.secureTextFields.firstMatch.waitForExistence(timeout: 15))
        system.typeText("1234\n") // a simulator takes any
        XCTAssertTrue(system.buttons["Done"].waitForExistence(timeout: 15))
        system.buttons["Done"].tap()
    }

    private func openParentSetup() throws {
        let parent = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Parent'")).firstMatch
        expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: parent)
        waitForExpectations(timeout: 15)
        parent.tap()
        let new = app.secureTextFields["New PIN (4–8 digits)"]
        if new.waitForExistence(timeout: 5) {
            new.tap(); app.typeText(pin)
            app.secureTextFields["Confirm PIN"].tap(); app.typeText(pin)
            app.buttons["Save PIN"].tap()
        } else { // kept in the Keychain from an earlier run
            unlockIfAsked()
        }
        XCTAssertTrue(app.buttons["Open for 30 minutes"].waitForExistence(timeout: 10)) // its first row
    }

    /// The system's own picker. A tap on a row opens it, one on its circle chooses it.
    private func chooseApps() async throws {
        try find(app.buttons["Choose apps to lock…"]).tap()
        let picker = app.navigationBars["Choose Activities"]
        XCTAssertTrue(picker.waitForExistence(timeout: 15))
        let games = app.buttons["Games"].images["circle"]
        XCTAssertTrue(games.waitForExistence(timeout: 15))
        games.tap()
        picture("picker")
        picker.buttons["Done"].tap() // the setup behind it has one too
        XCTAssertTrue(picker.waitForNonExistence(timeout: 10))
    }

    private func pair(_ side: String) async throws {
        let origin = try await server(side, "origin", as: String.self)
        let code = try await server(side, "code", as: String.self)
        try find(app.buttons["Enter the code instead"], up: true).tap()
        let address = app.textFields["https://opencozy.example.org"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap()
        // It starts with the address of the server in use.
        let old = address.value as? String ?? ""
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count) + origin)
        app.textFields["ABCD-EFGH"].tap(); app.typeText(code)
        app.buttons["Pair"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Paired for Robin'")).firstMatch.waitForExistence(timeout: 15))
    }

    /// Syncs, then reads the lock. What the servers were asked shows that the sync took place.
    private func expect(locked: Bool, _ what: String) async throws {
        for side in ["old", "new"] { try await server(side, "log") }
        try find(app.buttons["Sync now"]).tap()
        var asked: [String] = []
        for _ in 0..<50 where asked.isEmpty {
            try await Task.sleep(for: .milliseconds(200))
            for side in ["old", "new"] { asked += try await server(side, "log", as: [String].self) }
        }
        XCTAssertFalse(asked.isEmpty, "no sync: \(what)")
        try await Task.sleep(for: .seconds(2))
        picture(what)
        let says = app.staticTexts.matching(NSPredicate(format: "label == 'Locked' OR label ENDSWITH ', Locked' OR label CONTAINS 'Unlocked until'")).firstMatch
        XCTAssertTrue(try find(says).exists, what)
        XCTAssertEqual(says.label.contains("Unlocked until"), !locked, what)
        print("LIVE \(what): \(says.label)")
    }

    /// Parent setup asks for the PIN again after five minutes, and the run takes longer.
    private func unlockIfAsked() {
        let field = app.secureTextFields["Parent PIN"]
        guard field.exists else { return }
        field.tap(); app.typeText(pin)
        app.buttons["Unlock"].tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 10))
    }

    /// Scrolls to a row of the form.
    private func find(_ element: XCUIElement, up: Bool = false) throws -> XCUIElement {
        unlockIfAsked()
        for _ in 0..<6 where !element.isHittable { up ? app.swipeDown() : app.swipeUp() }
        for _ in 0..<6 where !element.isHittable { up ? app.swipeUp() : app.swipeDown() }
        XCTAssertTrue(element.exists, "\(element)")
        return element
    }

    private func picture(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["OPENCOZY_PICTURES"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
    }

    // MARK: The servers

    /// Asks `servers.mjs` to do something, as a parent would.
    @discardableResult
    private func server(_ side: String, _ what: String, _ value: Any = NSNull()) async throws -> Any? {
        let control = try XCTUnwrap(ProcessInfo.processInfo.environment["OPENCOZY_LIVE"].flatMap(URL.init), "Run it with run.sh.")
        var request = URLRequest(url: control.appending(path: "\(side)/\(what)"))
        request.httpMethod = "POST"
        request.timeoutInterval = 90 // the real server hears of its start within a minute
        request.httpBody = try JSONSerialization.data(withJSONObject: ["value": value])
        let (data, _) = try await URLSession.shared.data(for: request)
        let answer = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertNil(answer["error"], "\(side) \(what)")
        return answer["value"]
    }

    private func server<T>(_ side: String, _ what: String, as type: T.Type) async throws -> T {
        let value = try await server(side, what)
        return try XCTUnwrap(value as? T)
    }
}
