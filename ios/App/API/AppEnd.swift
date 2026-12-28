import Foundation

/// When this install of the app stops opening. The server warns parents a week before.
///
/// - Installed from a Mac: when the first of the provisioning profiles in it ends, its own or an extension's.
///   Apple documents the file and its `ExpirationDate` (TN3125).
/// - From TestFlight: 90 days after the upload, says Apple. The app doesn't know that day, only when it was
///   built (`BuildDate.txt`, written by a build phase in `project.yml`), which is a little earlier.
///
/// An App Store install would look like one from TestFlight. There is none.
enum AppEnd {
    static let testFlight: TimeInterval = 90 * 24 * 60 * 60

    /// For the server. Nil when the app can't find out.
    static let current: String? = {
        #if targetEnvironment(simulator)
        return nil // it never ends
        #else
        return date(profiles: profiles(in: .main), built: built(in: .main))?.formatted(.iso8601)
        #endif
    }()

    static func date(profiles: [Data], built: Date?) -> Date? {
        let profiles = profiles.map(ProvisioningProfile.plist(in:))
        var ends = profiles.compactMap { $0?["ExpirationDate"] as? Date }
        // A profile for the App Store or TestFlight names no devices, and its own date isn't the build's.
        let isOnDevices = profiles.contains { $0?["ProvisionedDevices"] != nil || $0?["ProvisionsAllDevices"] != nil }
        if !isOnDevices {
            // One that can't be read says nothing about where the app came from.
            guard let built, !profiles.contains(where: { $0 == nil }) else { return nil }
            ends.append(built.addingTimeInterval(testFlight))
        }
        return ends.min()
    }

    static func built(in bundle: Bundle) -> Date? {
        guard let file = bundle.url(forResource: "BuildDate", withExtension: "txt"),
              let text = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        return try? Date(text.trimmingCharacters(in: .whitespacesAndNewlines), strategy: .iso8601)
    }

    private static func profiles(in bundle: Bundle) -> [Data] {
        let extensions = bundle.builtInPlugInsURL.flatMap {
            try? FileManager.default.contentsOfDirectory(at: $0, includingPropertiesForKeys: nil)
        } ?? []
        return ([bundle.bundleURL] + extensions).compactMap { try? Data(contentsOf: $0.appending(path: "embedded.mobileprovision")) }
    }
}
