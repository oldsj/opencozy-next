import CryptoKit
import Foundation
@testable import OpenCozy

/// A stand-in for a server, answering the app's own HTTP client without a network. Each has a
/// host of its own, so tests can run side by side.
final class StandInServer: @unchecked Sendable {
    struct Request: Sendable {
        var method: String
        /// Path and query.
        var path: String
        var headers: [String: String]
        var body: Data

        var line: String { "\(method) \(path)" }
        var json: [String: Any] { (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:] }
    }

    struct Answer: Sendable {
        var status: Int
        var body: String
        var headers = ["Content-Type": "application/json"]

        static func ok(_ body: String) -> Answer { Answer(status: 200, body: body) }
        static let noContent = Answer(status: 204, body: "")
        /// This server's own error.
        static func error(_ status: Int, _ code: String) -> Answer {
            Answer(status: status, body: #"{"error":{"code":"\#(code)","message":"Said by OpenCozy."}}"#)
        }
        static func redirect(to url: URL) -> Answer { Answer(status: 302, body: "", headers: ["Location": url.absoluteString]) }
        /// Someone else's page.
        static func page(_ status: Int) -> Answer {
            Answer(status: status, body: "<!DOCTYPE html><title>Error</title>", headers: ["Content-Type": "text/html"])
        }
    }

    typealias Answers = @Sendable (Request) -> Answer?

    static let deviceId = "0195f2d4-0000-7000-8000-0000000000d1"

    let origin = URL(string: "https://\(UUID().uuidString.lowercased()).example.test")!
    private let lock = NSLock()
    private var log: [Request] = []
    private var answers: Answers

    /// `answers` returns nil for a connection that fails.
    init(_ answers: @escaping Answers) {
        self.answers = answers
        StandInProtocol.add(self)
    }

    var requests: [Request] { lock.withLock { log } }

    func answer(_ answers: @escaping Answers) { lock.withLock { self.answers = answers } }

    fileprivate func reply(to request: Request) -> Answer? {
        let answers = lock.withLock {
            log.append(request)
            return self.answers
        }
        return answers(request)
    }

    /// Reaches every stand-in.
    static var session: URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StandInProtocol.self]
        return URLSession(configuration: configuration)
    }

    /// The app's own signed client, as a paired device.
    func deviceAPI() -> HTTPOpenCozyAPI {
        HTTPOpenCozyAPI(baseURL: origin,
                        signer: DeviceRequestSigner(deviceId: Self.deviceId, key: SoftwareDeviceKey(key: P256.Signing.PrivateKey()),
                                                    clock: DeviceClock(defaultsSuite: "org.opencozy.tests.\(UUID().uuidString)")),
                        session: Self.session)
    }
}

final class StandInProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var servers: [String: StandInServer] = [:]

    static func add(_ server: StandInServer) { lock.withLock { servers[server.origin.host()!] = server } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url, let server = Self.lock.withLock({ Self.servers[url.host() ?? ""] }),
              let answer = server.reply(to: .init(method: request.httpMethod ?? "GET", path: DeviceRequestSigner.pathAndQuery(of: url),
                                                  headers: request.allHTTPHeaderFields ?? [:], body: Self.body(of: request))) else {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: answer.headers)!
        if let next = answer.headers["Location"].flatMap(URL.init(string:)) {
            var follow = request
            follow.url = next
            client?.urlProtocol(self, wasRedirectedTo: follow, redirectResponse: response)
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    /// URLSession hands a protocol the body as a stream.
    private static func body(of request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 4096)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(buffer, count: count) }
        return data
    }
}
