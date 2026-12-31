import AuthenticationServices
import CryptoKit
import Foundation
import SwiftUI

/// One sign-in of a parent phone, in the system's sheet. The app makes up a text (`verifier`) and
/// sends only its hash along. The code that comes back is worth nothing without the text, so it
/// doesn't matter who else sees the code.
struct PhoneSignIn {
    /// Shows the page in the system's sheet and returns the `opencozy://` address it ends at.
    typealias Sheet = @MainActor (_ page: URL) async throws -> URL

    enum Failure: Error, Equatable {
        /// The parent closed the sheet.
        case cancelled
        /// `no_adult`, `sign_in_failed` or `kid_device`; anything unexpected is `sign_in_failed`.
        case refused(String)

        var message: String? {
            switch self {
            case .cancelled: nil
            case .refused("no_adult"): "No adult here uses that Google account. Try another one, or ask whoever set up \(AppName.text)."
            case .refused("kid_device"): "This is a child's device. Sign in on your own phone."
            case .refused: "Signing in didn't finish. Try again."
            }
        }
    }

    static let scheme = "opencozy"

    let verifier: String

    init(random: Data = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }) {
        verifier = random.base64URL
    }

    var challenge: String { Data(SHA256.hash(data: Data(verifier.utf8))).base64URL }

    func page(at origin: URL) -> URL {
        origin.appending(path: "signin").appending(queryItems: [URLQueryItem(name: "for", value: "app"), URLQueryItem(name: "challenge", value: challenge)])
    }

    /// The one-time code in `opencozy://signin?code=…`.
    static func code(in callback: URL) throws -> String {
        guard callback.scheme == scheme, callback.host() == "signin",
              let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems else { throw Failure.refused("sign_in_failed") }
        if let error = items.first(where: { $0.name == "error" })?.value { throw Failure.refused(error) }
        guard let code = items.first(where: { $0.name == "code" })?.value, code.wholeMatch(of: /[A-Za-z0-9_-]{43}/) != nil else {
            throw Failure.refused("sign_in_failed")
        }
        return code
    }
}

extension WebAuthenticationSession {
    @MainActor
    func signIn(_ page: URL) async throws -> URL {
        do {
            return try await authenticate(using: page, callback: .customScheme(PhoneSignIn.scheme), preferredBrowserSession: nil, additionalHeaderFields: [:])
        } catch ASWebAuthenticationSessionError.canceledLogin {
            throw PhoneSignIn.Failure.cancelled
        }
    }
}

extension Data {
    /// base64url without padding (RFC 4648 §5).
    var base64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    init?(base64URL: String) {
        var s = base64URL.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        s += String(repeating: "=", count: (4 - s.count % 4) % 4)
        self.init(base64Encoded: s)
    }
}
