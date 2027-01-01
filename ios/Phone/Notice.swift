import CryptoKit
import Foundation
import UserNotifications

/// What a notification of the new server really says (`GET /api/phone/notifications/{itemId}`). Apple can read
/// what is sent, so that has only plain words for its kind.
struct Notice: Decodable, Equatable, Sendable {
    struct Button: Decodable, Equatable, Sendable {
        var does: String
        var childId: String?
        var title: String
    }

    var title: String
    var text: String
    var buttons: [Button]

    /// The plain words wait for this long at most.
    static let patience: TimeInterval = 10

    /// Keeps nothing, and gives up in time.
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = patience
        configuration.timeoutIntervalForResource = patience
        return URLSession(configuration: configuration)
    }()

    /// The thing a notification is about. Nil for one that says everything already, and for the old server's.
    static func item(in userInfo: [AnyHashable: Any]) -> String? {
        let id = (userInfo["opencozy"] as? [String: Any])?["itemId"] as? String
        return id.flatMap(UUID.init(uuidString:))?.uuidString.lowercased()
    }

    /// When a child's time was over, by the server's clock. Only a child's device gets one that says so.
    static func over(in userInfo: [AnyHashable: Any]) -> Date? {
        let over = (userInfo["opencozy"] as? [String: Any])?["over"] as? NSNumber
        return over.map { Date(timeIntervalSince1970: $0.doubleValue) }
    }

    /// Nil without a good answer: nobody is signed in, the server can't be reached, or there is nothing to say
    /// any more. Whatever it says, the phone stays signed in: only the app decides about that.
    static func ask(about item: String, as access: PhoneAccess, session: URLSession = session) async -> Notice? {
        var request = URLRequest(url: access.origin.appending(path: "api/phone/notifications/\(item)"),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: patience)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(access.token)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await session.answer(to: request), (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return try? JSONDecoder().decode(Notice.self, from: data)
    }

    /// The notification with the real words, and with the buttons once iOS knows them. Without an answer it is
    /// the one that came.
    static func content(for plain: UNNotificationContent, in place: Keychain = PhoneAccess.place(), session: URLSession = session,
                        learn: (UNNotificationCategory) async -> Bool = NoticeCategory.learn) async -> UNNotificationContent {
        guard let item = item(in: plain.userInfo), case .access(let access) = PhoneAccess.find(in: place),
              let notice = await ask(about: item, as: access, session: session),
              let content = plain.mutableCopy() as? UNMutableNotificationContent else { return plain }
        content.title = notice.title
        content.body = notice.text
        if let category = NoticeCategory.of(notice.buttons), await learn(category) { content.categoryIdentifier = category.identifier }
        return content
    }
}

/// What a button under a notification answers.
enum NoticeAnswer: Equatable, Sendable {
    case decide(ApprovalDecision)
    case time(TimeChoice)
    case watch(TVAnswer)

    /// Nil for one that this app doesn't know yet.
    init?(_ button: Notice.Button) {
        switch (button.does, button.childId) {
        case ("approve", _): self = .decide(.approve)
        case ("send_back", _): self = .decide(.reject)
        case ("time_30min", _): self = .time(.thirtyMinutes)
        case ("time_1h", _): self = .time(.oneHour)
        case ("time_all_day", _): self = .time(.allDay)
        case ("time_no", _): self = .time(.no)
        case ("watch_parents", _): self = .watch(.parents)
        case ("watch_child", let child?): self = .watch(.child(child))
        case ("watch_not_now", _): self = .watch(.notNow)
        default: return nil
        }
    }

    /// The ID that iOS gives back when somebody taps it.
    init?(action: String) {
        if let decision = ApprovalDecision(rawValue: action) {
            self = .decide(decision)
        } else if let choice = TimeChoice(rawValue: action) {
            self = .time(choice)
        } else if let answer = TVAnswer(action: action) {
            self = .watch(answer)
        } else {
            return nil
        }
    }

    var action: String {
        switch self {
        case .decide(let decision): decision.rawValue
        case .time(let choice): choice.rawValue
        case .watch(let answer): answer.action
        }
    }

    fileprivate var isNo: Bool { self == .decide(.reject) || self == .time(.no) }
}

/// What a notification action asks for.
enum ApprovalDecision: String, Sendable {
    case approve = "APPROVE"
    case reject = "REJECT"
}

/// The TIME_REQUEST actions, and the answer each sends.
enum TimeChoice: String, CaseIterable, Sendable {
    case thirtyMinutes = "TIME_30"
    case oneHour = "TIME_60"
    case allDay = "TIME_ALL_DAY"
    case no = "TIME_NO"

    var wire: String {
        switch self {
        case .thirtyMinutes: "30min"
        case .oneHour: "1h"
        case .allDay: "all_day"
        case .no: "no"
        }
    }

    var title: String {
        switch self {
        case .thirtyMinutes: "30 min"
        case .oneHour: "1 hour"
        case .allDay: "All day"
        case .no: "No"
        }
    }
}

/// Who is watching a TV that asks.
enum TVAnswer: Equatable, Sendable {
    case parents
    case child(String)
    case notNow

    private static let childs = "WATCH_CHILD:"

    init?(action: String) {
        switch action {
        case "WATCH_PARENTS": self = .parents
        case "WATCH_NOT_NOW": self = .notNow
        default:
            guard action.hasPrefix(Self.childs) else { return nil }
            self = .child(String(action.dropFirst(Self.childs.count)))
        }
    }

    var action: String {
        switch self {
        case .parents: "WATCH_PARENTS"
        case .child(let id): Self.childs + id
        case .notNow: "WATCH_NOT_NOW"
        }
    }
}

/// The buttons of one notification. iOS shows only those of a category that it was told before, so each set of
/// buttons is a category of its own.
enum NoticeCategory {
    /// How the names of these begin, and of no other.
    static let prefix = "notice."

    /// Nil without a button that this app knows.
    static func of(_ buttons: [Notice.Button]) -> UNNotificationCategory? {
        let known = buttons.compactMap { button in NoticeAnswer(button).map { ($0, button.title) } }
        guard !known.isEmpty else { return nil }
        // They work on a locked iPhone and from an Apple Watch: no Face ID, and the app stays closed.
        let actions = known.map { UNNotificationAction(identifier: $0.action, title: $1, options: $0.isNo ? [.destructive] : []) }
        let all = known.map { "\($0.action)=\($1)" }.joined(separator: "\n")
        let name = SHA256.hash(data: Data(all.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
        return UNNotificationCategory(identifier: prefix + name, actions: actions, intentIdentifiers: [], options: [])
    }

    /// Adds it to those that iOS knows, and says whether it does now. iOS takes the whole list at once and tells
    /// nobody when it is done, so it is read back. Another notification may have written its own in between.
    static func learn(_ category: UNNotificationCategory) async -> Bool {
        let center = UNUserNotificationCenter.current()
        for _ in 0..<4 {
            let known = await center.notificationCategories()
            if known.contains(where: { $0.identifier == category.identifier }) { return true }
            center.setNotificationCategories(known.union([category]))
        }
        return false
    }
}

extension URLSession {
    /// The answer of the server that was asked. A redirect counts as the answer: following it would
    /// take the request, and a bearer token with it, wherever it points. Cookies are neither sent nor
    /// kept; only the web view has any.
    func answer(to request: URLRequest) async throws -> (Data, URLResponse) {
        var request = request
        request.httpShouldHandleCookies = false
        return try await data(for: request, delegate: NoRedirects())
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest) async -> URLRequest? { nil }
    }
}
