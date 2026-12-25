import Foundation
import WebKit

/// Who the app's persistent web data (cookies, local storage, caches) belongs to.
///
/// Every web view shares `WKWebsiteDataStore.default()`. The server resolves an
/// adult cookie before anything else, so an adult sign-in left over from parent
/// mode would make the kid web view act as the adult. So the store is wiped:
/// - before a web view loads for a different owner than last time (role, server
///   or pairing changed, even across a crash or relaunch), and
/// - straight away when the role changes, on unpair and lock, and when a parent
///   phone forgets its server.
///
/// Operations run in call order, so a wipe requested by a role switch always
/// finishes before the next web view's `prepare` lets it load.
@MainActor
final class WebDataGate {
    enum Owner: Equatable {
        case kid(deviceId: String, origin: URL)
        case parent(origin: URL)

        var key: String {
            switch self {
            case .kid(let deviceId, let origin): "kid|\(deviceId)|\(origin.absoluteString)"
            case .parent(let origin): "parent|\(origin.absoluteString)"
            }
        }
    }

    static let shared = WebDataGate()
    private static let ownerKey = "webData.owner.v1"

    private let defaults: UserDefaults
    private let clearStore: @MainActor () async -> Void
    private var queue: Task<Void, Never>?

    init(defaults: UserDefaults = .standard, clear: @escaping @MainActor () async -> Void = WebDataGate.clearDefaultStore) {
        self.defaults = defaults
        self.clearStore = clear
    }

    var owner: String? { defaults.string(forKey: Self.ownerKey) }

    /// Call before a web view's first load. Wipes the store unless it already
    /// belongs to `owner`.
    func prepare(for owner: Owner) async {
        await enqueue { [self] in
            guard self.owner != owner.key else { return }
            await clearStore()
            defaults.set(owner.key, forKey: Self.ownerKey)
        }.value
    }

    /// Role change, unpair, lock, forgetting the server: wipe now. Ordered before
    /// any later `prepare`.
    @discardableResult
    func reset() -> Task<Void, Never> {
        defaults.removeObject(forKey: Self.ownerKey)
        return enqueue { [self] in await clearStore() }
    }

    private func enqueue(_ operation: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        let previous = queue
        let task = Task { @MainActor in
            await previous?.value
            await operation()
        }
        queue = task
        return task
    }

    static func clearDefaultStore() async {
        await WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }
}
