import Foundation

/// What a parent's phone asks the new server with: where that is, and this phone's session. The app and its
/// notification extension share it in a keychain group of their own, which nothing else is signed for.
/// Only the app writes it.
struct PhoneAccess: Codable, Equatable, Sendable {
    /// The only place the token is ever sent to. It never comes from a notification.
    var origin: URL
    var token: String

    private static let account = "phone-access.v1"

    /// Where it is, beside the app's own keychain items. The name is another one, so neither finds or deletes
    /// the other's. The group comes from the build (`project.yml`).
    static func place(beside own: Keychain = Keychain()) -> Keychain {
        Keychain(service: own.service + ".phone", group: Bundle.main.object(forInfoDictionaryKey: "OpenCozyPhoneGroup") as? String)
    }

    enum Found: Equatable {
        case access(PhoneAccess)
        case nothing
        case unreadable
    }

    static func find(in place: Keychain) -> Found {
        switch place.find(account) {
        case .item(let data): (try? JSONDecoder().decode(PhoneAccess.self, from: data)).map(Found.access) ?? .nothing
        case .nothing: .nothing
        case .unreadable: .unreadable
        }
    }

    /// Says whether it can really be read there. If not, nothing is left behind.
    func save(in place: Keychain) -> Bool {
        if let data = try? JSONEncoder().encode(self), place.set(data, for: Self.account), Self.find(in: place) == .access(self) { return true }
        Self.forget(in: place)
        return false
    }

    static func forget(in place: Keychain) { place.set(nil as Data?, for: account) }
}
