import Foundation
import Observation

/// Signs the web view in with what the app itself holds. Done on launch and whenever the web view
/// reports that its session ended (sign-in page or 401). Exchanges are capped so a server that keeps
/// refusing the cookie can't make the app loop.
///
/// - A child's device: a signed `POST /api/device/web-session` returns a one-time URL, and opening it
///   sets the child's session cookie.
/// - A parent's phone: `POST /api/phone/web-session` answers with the cookie, and `exchange` returns
///   the page to open.
@MainActor
@Observable
final class WebSession {
    enum State: Equatable {
        case idle
        case signingIn
        case signedIn
        case unreachable
        case failed(String)
    }

    static let maxExchanges = 3
    static let exchangeWindow: TimeInterval = 2 * 60
    static let loopMessage = "\(AppName.text) keeps ending this device's session. A parent can check it in \(AppName.text) under Manage → Devices, then try again."
    static let parentLoopMessage = "\(AppName.text) keeps ending this phone's session. Try again, or sign this phone out under the bell and sign in again."
    static let unsupportedMessage = "This \(AppName.text) server doesn't support the app's web view yet. Update \(AppName.text) on the server, then try again."

    private(set) var state: State = .idle
    @ObservationIgnored private var recent: [Date] = []
    @ObservationIgnored private let loopMessage: String
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private let exchange: @MainActor () async throws -> URL
    @ObservationIgnored private let load: @MainActor (URL) -> Void

    init(loopMessage: String = WebSession.loopMessage,
         now: @escaping () -> Date = Date.init,
         exchange: @escaping @MainActor () async throws -> URL,
         load: @escaping @MainActor (URL) -> Void) {
        self.loopMessage = loopMessage
        self.now = now
        self.exchange = exchange
        self.load = load
    }

    /// Gets a fresh exchange URL and loads it. `userInitiated` (Try again) resets
    /// the loop guard.
    func signIn(userInitiated: Bool = false) async {
        guard state != .signingIn else { return }
        let time = now()
        if userInitiated { recent = [] }
        recent = recent.filter { time.timeIntervalSince($0) < Self.exchangeWindow }
        guard recent.count < Self.maxExchanges else {
            state = .failed(loopMessage)
            return
        }
        recent.append(time)
        state = .signingIn
        do {
            load(try await exchange())
            state = .signedIn
        } catch APIError.transport {
            state = .unreachable
        } catch APIError.server(404, _, _) {
            state = .failed(Self.unsupportedMessage)
        } catch APIError.server(let status, _, _) where status >= 500 {
            state = .failed("\(AppName.text) had a problem. Try again in a moment.")
        } catch {
            state = .failed(error.localizedDescription)
        }
    }
}
