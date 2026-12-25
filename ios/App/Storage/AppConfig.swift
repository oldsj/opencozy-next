import Foundation

/// Kid-device settings for one server: the device's pairing with it. The server origin and
/// device ID aren't secret and live in UserDefaults; the device key lives in the Secure Enclave
/// (wrapped in the Keychain). None of it is shared with the extensions.
struct AppConfig: Sendable {
    /// Whose pairing this is. The old server's keeps the names it has always had, so it survives
    /// the update. The new server's sits beside it (`on(_:)`).
    private(set) var side = ServerSide.old
    private var baseURLKey: String { side == .old ? "baseURL.v2" : "new.baseURL.v1" }
    private var deviceIdKey: String { side == .old ? "deviceId.v1" : "new.deviceId.v1" }

    var keys = DeviceKeyStore()
    var clock = DeviceClock()
    /// Tests use their own suite.
    var defaultsSuite: String?
    private var defaults: UserDefaults { defaultsSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard }

    var baseURL: URL? {
        get { defaults.string(forKey: baseURLKey).flatMap(URL.init(string:)) }
        nonmutating set { defaults.set(newValue?.absoluteString, forKey: baseURLKey) }
    }

    var deviceId: String? {
        get { defaults.string(forKey: deviceIdKey) }
        nonmutating set { defaults.set(newValue, forKey: deviceIdKey) }
    }

    /// The same install's pairing with that server.
    func on(_ side: ServerSide) -> AppConfig {
        var config = self
        config.side = side
        config.keys.side = side
        config.clock.side = side
        return config
    }

    /// Whether there is a pairing with this server, whether or not its key can be read now.
    var isKnown: Bool { baseURL != nil && deviceId != nil }

    /// Which server the device follows when it knows both.
    var inCharge: ServerInCharge { ServerInCharge(defaultsSuite: defaultsSuite) }

    /// The signer for this device, if it's paired and its key is readable.
    var signer: DeviceRequestSigner? {
        guard let deviceId, let key = keys.load() else { return nil }
        return DeviceRequestSigner(deviceId: deviceId, key: key, clock: clock)
    }

    var isConfigured: Bool { baseURL != nil && signer != nil }

    /// Phase 1 kept a bearer API key (`ocz_…`) in the Keychain and the server URL
    /// under `baseURL.v1`. Pairing replaced both; delete them so no bearer secret
    /// stays on the device. Safe to call repeatedly.
    static let legacyTokenAccount = "api-credential.v1"
    static let legacyBaseURLKey = "baseURL.v1"

    func purgeLegacyCredential() {
        keys.keychain.set(nil as String?, for: Self.legacyTokenAccount)
        defaults.removeObject(forKey: Self.legacyBaseURLKey)
    }

    /// Forgets this pairing on this device. The server-side device stays until an
    /// adult revokes it in Manage → Devices.
    func forgetPairing() {
        deviceId = nil
        baseURL = nil
        keys.delete()
    }
}
