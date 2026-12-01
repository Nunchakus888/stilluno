import Foundation
import StillunoCore

private final class RefuseRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// Foreground-only bounded HTTPS downloads. No device identity, token, cookies,
/// request history, or user URL is sent to the static release CDN.
struct ReleaseDownloader: Sendable {
    let configuration: RuntimeConfiguration

    func fetch(previous: AcceptedRelease?) async throws -> VerifiedRelease {
        let channelURL = configuration.cdnOrigin.appendingPathComponent("channels")
            .appendingPathComponent(configuration.trust.channel + ".json")
        let pointer = try await download(channelURL, limit: 8_192)
        let releaseID = try ReleaseVerifier.discoveryReleaseID(pointer, channel: configuration.trust.channel)
        let directory = configuration.cdnOrigin.appendingPathComponent("releases").appendingPathComponent(releaseID)
        let raw = try await download(directory.appendingPathComponent("manifest.payload.json"), limit: ReleaseVerifier.manifestLimit)
        let signature = try await download(directory.appendingPathComponent("manifest.sig"), limit: 64)
        let manifest = try ReleaseVerifier.verifyManifest(raw, signature: signature, trust: configuration.trust, previous: previous)
        guard manifest.releaseId == releaseID else { throw ReleaseError.invalidManifest }
        // URL validation occurs in verifyManifest before any artifact request.
        guard let bloomURL = URL(string: manifest.artifacts.bloom.url),
              let catalogURL = URL(string: manifest.artifacts.catalog.url) else { throw ReleaseError.forbiddenOrigin }
        let bloom = try await download(bloomURL, limit: manifest.artifacts.bloom.bytes)
        let catalog = try await download(catalogURL, limit: manifest.artifacts.catalog.bytes)
        return try ReleaseVerifier.verify(rawManifest: raw, signature: signature, bloomPlist: bloom,
                                          catalogData: catalog, trust: configuration.trust, previous: previous)
    }

    private func download(_ url: URL, limit: Int) async throws -> Data {
        guard url.scheme == "https", let host = url.host, configuration.trust.artifactOrigins.contains("https://" + host),
              url.port == nil, url.user == nil, url.password == nil, url.fragment == nil, url.query == nil
        else { throw ReleaseError.forbiddenOrigin }
        let settings = URLSessionConfiguration.ephemeral
        settings.urlCache = nil
        settings.httpCookieStorage = nil
        settings.httpShouldSetCookies = false
        settings.timeoutIntervalForRequest = 20
        settings.timeoutIntervalForResource = 60
        settings.waitsForConnectivity = false
        let session = URLSession(configuration: settings, delegate: RefuseRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = "GET"
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              http.url == url, response.expectedContentLength <= Int64(limit)
        else { throw ReleaseError.invalidResponse }
        var data = Data()
        data.reserveCapacity(min(limit, 16_384))
        for try await byte in bytes {
            guard data.count < limit else { throw ReleaseError.oversizedData }
            data.append(byte)
        }
        guard !data.isEmpty else { throw ReleaseError.invalidResponse }
        return data
    }
}
