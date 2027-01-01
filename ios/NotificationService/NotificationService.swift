import UserNotifications

/// Puts the real words and the buttons into a notification before a parent's phone shows it. iOS starts this for
/// those that say so (`mutable-content`). A child's device gets none of them.
final class NotificationService: UNNotificationServiceExtension {
    private var work: Task<Void, Never>?
    private var delivery: Delivery?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        let delivery = Delivery(plain: request.content, handler: contentHandler)
        self.delivery = delivery
        work = Task { delivery.give(await Notice.content(for: delivery.plain)) }
    }

    /// iOS waits no longer. This comes long after `Notice.patience`.
    override func serviceExtensionTimeWillExpire() {
        work?.cancel()
        if let delivery { delivery.give(delivery.plain) }
    }
}

/// Hands the notification back once, whoever comes first.
private final class Delivery: @unchecked Sendable {
    let plain: UNNotificationContent
    private let lock = NSLock()
    private var handler: ((UNNotificationContent) -> Void)?

    init(plain: UNNotificationContent, handler: @escaping (UNNotificationContent) -> Void) {
        self.plain = plain
        self.handler = handler
    }

    func give(_ content: UNNotificationContent) {
        let handler = lock.withLock {
            defer { self.handler = nil }
            return self.handler
        }
        handler?(content)
    }
}
