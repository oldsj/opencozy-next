import FamilyControls
import Foundation
import ManagedSettings

/// What the lock needs of `ManagedSettingsStore` to shield apps. Tests have one of their own.
protocol LockShield {
    /// Whether it covers anything, as far as this process is told. Only the app asks: developers report that an
    /// extension always reads nothing.
    var isUp: Bool { get }
    /// In groups that one store takes.
    func put(_ groups: [Set<ApplicationToken>], categories: ShieldSettings.ActivityCategoryPolicy<Application>?)
    func lift()
}

struct SystemShield: LockShield {
    let store: SharedStore
    private let settings = ManagedSettingsStore(named: .openCozy)

    init(store: SharedStore) { self.store = store }

    var isUp: Bool { settings.shield.applications != nil || settings.shield.applicationCategories != nil }

    func put(_ groups: [Set<ApplicationToken>], categories: ShieldSettings.ActivityCategoryPolicy<Application>?) {
        let before = store.shieldStores, stores = stores(max(before, groups.count))
        if groups.count > before { store.shieldStores = stores.count } // first, or a lost count would keep some locked
        for (index, settings) in stores.enumerated() {
            settings.shield.applications = index < groups.count ? groups[index] : nil
        }
        if groups.count < before { store.shieldStores = max(1, groups.count) }
        settings.shield.applicationCategories = categories
        // Websites are never shielded: browsers stay open (Wikipedia, school sites).
        // Picked categories would otherwise block every site in them, in every
        // browser. Cleared explicitly so an earlier version's web shields go away.
        settings.shield.webDomains = nil
        settings.shield.webDomainCategories = nil
    }

    func lift() {
        for settings in stores(store.shieldStores) { settings.shield.applications = nil }
        settings.shield.applicationCategories = nil
        settings.shield.webDomains = nil
        settings.shield.webDomainCategories = nil
    }

    /// Lifts it for one app.
    func exempt(_ token: ApplicationToken) {
        for settings in stores(store.shieldStores) {
            if var apps = settings.shield.applications, apps.remove(token) != nil {
                settings.shield.applications = apps.isEmpty ? nil : apps
            }
        }
        if case .specific(let categories, let except) = settings.shield.applicationCategories, !except.contains(token),
           except.count < ShieldPlan<ApplicationToken, ActivityCategoryToken>.limit {
            settings.shield.applicationCategories = .specific(categories, except: except.union([token]))
        }
    }

    /// The stores that hold the single apps: the lock's own, and more of them when there are many apps.
    private func stores(_ count: Int) -> [ManagedSettingsStore] {
        [settings] + (1..<max(1, count)).map { ManagedSettingsStore(named: .init("org.opencozy.screen-time.\($0 + 1)")) }
    }
}
