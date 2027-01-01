import Foundation

/// One look at the lock: when, who looked, and what came of it. With these a real device can tell which of the ways to
/// lock work there. They stay on the device and name no app and no child.
public struct LockNote: Codable, Equatable, Sendable {
    public static let most = 60

    public enum Caller: String, Codable, Sendable {
        case app
        /// The monitor, called for one of its schedules: the window's own, the second one, the one for the use of the apps,
        /// or an hourly round.
        case window, backstop, use, round
        case notice, shieldButton

        /// Which process that is. Each keeps its own notes, so none is lost when two of them look at once.
        var keeper: Keeper {
            switch self {
            case .app: .app
            case .window, .backstop, .use, .round: .monitor
            case .notice: .notice
            case .shieldButton: .shield
            }
        }
    }

    enum Keeper: String, CaseIterable { case app, monitor, notice, shield }

    public enum Did: String, Codable, Sendable {
        case locked, alreadyLocked, leftOpen, opened
        /// The notification extension, which can't tell whether iOS let it.
        case tried
    }

    public var at: Date
    public var by: Caller
    /// What iOS called the monitor for.
    public var call: ScreenTimeLock.Call?
    public var did: Did
}
