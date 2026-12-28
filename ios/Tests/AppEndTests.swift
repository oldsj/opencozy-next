import Foundation
import Testing
@testable import OpenCozy

struct AppEndTests {
    private func date(_ text: String) throws -> Date { try Date(text, strategy: .iso8601) }

    /// Made up: a property list between bytes that stand in for the signature.
    private func profile(ends: String, devices: Bool = true) -> Data {
        let plist = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0"><dict><key>Name</key><string>Example</string>
        <key>CreationDate</key><date>2026-03-01T10:00:00Z</date>
        <key>ExpirationDate</key><date>\(ends)</date>
        \(devices ? "<key>ProvisionedDevices</key><array><string>EXAMPLE-DEVICE</string></array>" : "")
        </dict></plist>
        """
        return Data([0x30, 0x82, 0x0f, 0x00]) + Data(plist.utf8) + Data([0xa0, 0x82])
    }

    @Test func theFirstProfileThatEndsCounts() throws {
        let profiles = [profile(ends: "2027-03-01T10:00:00Z"), profile(ends: "2027-02-10T08:30:00Z")]
        let built = try date("2026-03-02T00:00:00Z"), first = try date("2027-02-10T08:30:00Z")
        #expect(AppEnd.date(profiles: profiles, built: built) == first)
    }

    @Test func aTestFlightBuildLasts90Days() throws {
        let built = try date("2026-03-01T12:00:00Z"), end = try date("2026-05-30T12:00:00Z")
        #expect(AppEnd.date(profiles: [], built: built) == end)
        #expect(AppEnd.date(profiles: [profile(ends: "2027-03-01T10:00:00Z", devices: false)], built: built) == end)
    }

    @Test func whatItCannotReadItDoesNotGuess() throws {
        let built = try date("2026-03-01T12:00:00Z")
        #expect(AppEnd.date(profiles: [], built: nil) == nil)
        #expect(AppEnd.date(profiles: [Data([1, 2, 3])], built: built) == nil)
    }

    @Test func theBuildSaysWhenItWasMade() throws {
        let built = try #require(AppEnd.built(in: .main))
        #expect(built <= Date() && built > Date().addingTimeInterval(-24 * 60 * 60))
    }

    @Test func onlyTheNewServerHearsOfIt() throws {
        let request = PushTokenRequest(token: "ab", environment: .production, appEndsAt: "2026-05-30T12:00:00Z")
        func keys(_ request: PushTokenRequest) throws -> Set<String> {
            let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: Any]
            return Set(try #require(body).keys)
        }
        let (new, old) = (try keys(request), try keys(request.forOldServer))
        #expect(new == ["token", "environment", "appEndsAt"])
        #expect(old == ["token", "environment"])
    }
}
