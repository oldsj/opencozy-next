import Foundation

/// One look at the lock: when, who looked, and what came of it. With these a real device can tell which of the ways to
/// lock work there. They stay on the device and name no app and no child.
public struct LockNote: Codable, Equatable, Sendable {
    public static let most = 60

    public enum Caller: String, Codable, Sendable {
        case app
        /// A schedule of a window began, is about to end, or ended.
        case start, warning, end
        case backstop, round
        /// The chosen apps were used for a while.
        case use
        case notice, shieldButton

        /// Which process that is. Each keeps its own notes, so none is lost when two of them look at once.
        var keeper: Keeper {
            switch self {
            case .app: .app
            case .start, .warning, .end, .backstop, .round, .use: .monitor
            case .notice: .notice
            case .shieldButton: .shield
            }
        }
    }

    enum Keeper: String, CaseIterable { case app, monitor, notice, shield }

    public enum Did: String, Codable, Sendable {
        case locked, alreadyLocked, leftOpen, opened
    }

    public var at: Date
    public var by: Caller
    public var did: Did
}
