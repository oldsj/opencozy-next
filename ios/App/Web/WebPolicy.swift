import CoreFoundation
import Foundation

/// Where the web view may go. Pure, so it's tested without WebKit.
enum WebPolicy {
    enum Decision: Equatable {
        /// Load it in the web view.
        case allow
        /// Hand it to the system (Safari, Mail, Phone).
        case openExternally
        /// Drop it.
        case cancel
    }

    /// The web view stays on the canonical origin. Links elsewhere open in Safari,
    /// `mailto:`/`tel:` go to the system, and anything else is dropped. Frames from
    /// other origins are refused too: the web app embeds none.
    static func decide(_ url: URL?, origin: URL, isMainFrame: Bool) -> Decision {
        guard let url, let scheme = url.scheme?.lowercased() else { return .cancel }
        switch scheme {
        case "about":
            return .allow
        case "http", "https":
            if isSameOrigin(url, origin) { return .allow }
            return isMainFrame ? .openExternally : .cancel
        case "mailto", "tel", "sms":
            return isMainFrame ? .openExternally : .cancel
        case "blob", "data":
            return isMainFrame ? .cancel : .allow
        default:
            return .cancel
        }
    }

    /// Same scheme, host and port (defaults filled in).
    static func isSameOrigin(_ url: URL, _ origin: URL) -> Bool {
        guard let a = Origin(url), let b = Origin(origin) else { return false }
        return a == b
    }

    /// On a kid device, these pages mean the child web session has ended
    /// (missing, expired, revoked or reassigned) and a new exchange is needed:
    /// `/device/expired` is the server's signal, and an adult's sign-in (`/login`,
    /// `/signin`) is never right on a child's device.
    static func isSessionEndedPage(_ url: URL?, origin: URL) -> Bool {
        guard let url, isSameOrigin(url, origin) else { return false }
        let path = url.path(percentEncoded: false)
        return ["/device/expired", "/login", "/signin"].contains { path == $0 || path.hasPrefix($0 + "/") }
    }

    /// `/signin`, where Google asks who it is. It refuses to do that inside a web view.
    static func isSignInPage(_ url: URL?, origin: URL) -> Bool {
        guard let url, isSameOrigin(url, origin) else { return false }
        return url.path(percentEncoded: false) == "/signin"
    }

    /// Where `/signin?next=` or `/login?next=` goes on to: a path of this app. Never another site, the
    /// API or the sign-in itself.
    static func next(in url: URL?, origin: URL) -> URL? {
        guard let url, let next = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "next" })?.value,
              next.hasPrefix("/"), let target = URL(string: next, relativeTo: origin)?.absoluteURL, isSameOrigin(target, origin) else { return nil }
        let path = target.path(percentEncoded: false)
        guard !path.contains("//"), !path.contains("/."), !["api", "signin", "login"].contains(path.split(separator: "/").first) else { return nil }
        return target
    }

    private struct Origin: Equatable {
        var scheme: String
        var host: String
        var port: Int

        init?(_ url: URL) {
            guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
                  let host = url.host()?.lowercased(), !host.isEmpty else { return nil }
            self.scheme = scheme
            self.host = host
            self.port = url.port ?? (scheme == "https" ? 443 : 80)
        }
    }
}

struct PageNavigation: Equatable {
    let count: Int
    let rail: Bool
}

/// The only messages accepted from the main frame of this app's origin.
/// Opening a native control never chooses an action inside it.
enum ShellMessage: Equatable {
    case screenTimeChanged
    case navigation(PageNavigation?)
    case openNotifications
    case openMore

    static let handlerName = "opencozy"

    init?(body: Any, source: URL?, isMainFrame: Bool, origin: URL) {
        guard isMainFrame, let source, WebPolicy.isSameOrigin(source, origin),
              let dict = body as? [String: Any], let type = dict["type"] as? String else { return nil }
        switch type {
        case "screenTimeChanged": self = .screenTimeChanged
        case "openNotifications": self = .openNotifications
        case "openMore": self = .openMore
        case "navigation":
            // WebKit bridges both booleans and numbers to NSNumber. Swift casts
            // alone also accept 1 as true and false as 0.
            guard let value = dict["count"] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
                  let count = value as? Int, (0...9999).contains(count),
                  let rail = dict["rail"] as? NSNumber, CFGetTypeID(rail) == CFBooleanGetTypeID() else { return nil }
            if let active = dict["active"] {
                guard let flag = active as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID() else { return nil }
                if !flag.boolValue {
                    self = .navigation(nil)
                    return
                }
            }
            self = .navigation(PageNavigation(count: count, rail: rail.boolValue))
        default: return nil
        }
    }
}
