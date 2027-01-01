import UserNotifications

/// Runs before a notification is shown, for those that say so (`mutable-content`). On a parent's phone it puts in the
/// real words and the buttons. On a child's device it locks, if the notification says that time is over: iOS starts
/// this also when somebody swiped the app away, which then gets no silent notification.
final class NotificationService: UNNotificationServiceExtension {
    private var work: Task<Void, Never>?
    private var delivery: Delivery?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        let delivery = Delivery(plain: request.content, handler: contentHandler)
        self.delivery = delivery
        // The lock first. Whatever comes of it, the notification is shown.
        if let over = Notice.over(in: request.content.userInfo) { ScreenTimeLock().heard(over: over) }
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
