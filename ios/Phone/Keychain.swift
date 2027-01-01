import Foundation
import Security

/// Minimal generic-password Keychain wrapper for the app's own secrets.
/// Items are device-only and readable after first unlock, so they never sync to
/// iCloud or move to another device in a backup.
struct Keychain: Sendable {
    var service = "org.opencozy.ios"
    /// Who can read it: everything signed for this access group. Without one, only the app itself, whose own
    /// group is the first in its entitlements.
    var group: String?

    enum Found: Equatable {
        case item(Data)
        case nothing
        /// There may be one: the iPhone hasn't been unlocked since it started, or this isn't signed for the group.
        case unreadable
    }

    func find(_ account: String) -> Found {
        var query = base(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        switch SecItemCopyMatching(query as CFDictionary, &result) {
        case errSecSuccess: return (result as? Data).map(Found.item) ?? .unreadable
        case errSecItemNotFound: return .nothing
        default: return .unreadable
        }
    }

    func data(for account: String) -> Data? {
        guard case .item(let data) = find(account) else { return nil }
        return data
    }

    func string(for account: String) -> String? {
        data(for: account).flatMap { String(data: $0, encoding: .utf8) }
    }

    @discardableResult
    func set(_ data: Data?, for account: String) -> Bool {
        SecItemDelete(base(account) as CFDictionary)
        guard let data else { return true }
        var item = base(account)
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    @discardableResult
    func set(_ string: String?, for account: String) -> Bool {
        set(string.map { Data($0.utf8) }, for: account)
    }

    private func base(_ account: String) -> [String: Any] {
        var item: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                   kSecAttrService as String: service,
                                   kSecAttrAccount as String: account]
        if let group { item[kSecAttrAccessGroup as String] = group }
        return item
    }
}
