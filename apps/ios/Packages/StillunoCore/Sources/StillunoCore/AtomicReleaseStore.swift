import Foundation

/// The containing app is the only writer. The extension reads one atomic pointer,
/// then immutable files. This is a local disk transaction, not a PIR transaction.
public struct AtomicReleaseStore: Sendable {
    private struct State: Codable {
        let active: AcceptedRelease
        let highestAccepted: AcceptedRelease
    }
    public let root: URL

    public init(root: URL) throws {
        guard root.isFileURL else { throw ReleaseError.unsafeStorage }
        self.root = root.standardizedFileURL.resolvingSymlinksInPath()
    }

    public func highestAccepted() throws -> AcceptedRelease? { try state()?.highestAccepted }

    public func loadActive(trust: ReleaseTrust) throws -> VerifiedRelease? {
        guard let state = try state() else { return nil }
        let release = try load(id: state.active.releaseId, trust: trust, previous: state.active)
        guard release.accepted == state.active,
              state.highestAccepted.channel == state.active.channel,
              state.highestAccepted.sequence >= state.active.sequence
        else { throw ReleaseError.unsafeStorage }
        return release
    }

    /// Extension path: verify the signed manifest and Bloom only. The catalog is
    /// not needed for filtering and must not consume the extension's memory budget.
    public func loadPrefilter(trust: ReleaseTrust) throws -> StoredPrefilter? {
        guard let state = try state() else { return nil }
        let id = state.active.releaseId
        guard ReleaseTrust.matches(id, "^[a-z0-9][a-z0-9._-]{2,95}$"),
              state.highestAccepted.channel == state.active.channel,
              state.highestAccepted.sequence >= state.active.sequence else { throw ReleaseError.unsafeStorage }
        let directory = root.appendingPathComponent("releases", isDirectory: true).appendingPathComponent(id, isDirectory: true)
        let raw = try read(directory.appendingPathComponent("manifest.payload.json"), limit: ReleaseVerifier.manifestLimit)
        let signature = try read(directory.appendingPathComponent("manifest.sig"), limit: 64)
        let manifest = try ReleaseVerifier.verifyManifest(raw, signature: signature, trust: trust, previous: state.active)
        guard manifest.releaseId == id, ReleaseVerifier.sha256(raw) == state.active.manifestHash,
              manifest.sequence == state.active.sequence else { throw ReleaseError.unsafeStorage }
        let bytes = try read(directory.appendingPathComponent("bloom.plist"), limit: ReleaseVerifier.artifactLimit)
        try ReleaseVerifier.verifyArtifact(bytes, descriptor: manifest.artifacts.bloom)
        return try StoredPrefilter(tag: manifest.artifacts.bloom.sha256, bloom: ReleaseVerifier.decodeBloom(bytes))
    }

    /// Installs a verified release without changing the active pointer. Existing
    /// release IDs must resolve to exactly the same signed bytes and artifacts.
    public func stage(_ release: VerifiedRelease) throws {
        let manager = FileManager.default
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        let versions = root.appendingPathComponent("releases", isDirectory: true)
        try manager.createDirectory(at: versions, withIntermediateDirectories: true)
        try requireInsideRoot(versions)
        let destination = versions.appendingPathComponent(release.manifest.releaseId, isDirectory: true)
        let files: [(String, Data)] = [
            ("manifest.payload.json", release.rawManifest), ("manifest.sig", release.signature),
            ("bloom.plist", release.bloomPlist), ("catalog.json", release.catalogData)
        ]
        if manager.fileExists(atPath: destination.path) {
            for (name, data) in files {
                guard try read(destination.appendingPathComponent(name), limit: ReleaseVerifier.artifactLimit) == data
                else { throw ReleaseError.immutableConflict }
            }
            return
        }
        let temporary = versions.appendingPathComponent(".stage-" + UUID().uuidString, isDirectory: true)
        try manager.createDirectory(at: temporary, withIntermediateDirectories: false)
        defer { try? manager.removeItem(at: temporary) }
        for (name, data) in files {
            let url = temporary.appendingPathComponent(name)
            try writeAtomically(data, to: url)
            try manager.setAttributes([.posixPermissions: 0o444], ofItemAtPath: url.path)
        }
        try manager.moveItem(at: temporary, to: destination)
    }

    /// Advances the monotonic watermark and active release in a single atomic file
    /// replacement. No deletion/rollback API permits lowering the watermark.
    public func activate(_ release: VerifiedRelease, trust: ReleaseTrust) throws {
        let previous = try highestAccepted()
        let staged = try load(id: release.manifest.releaseId, trust: trust, previous: previous)
        guard staged.manifestHash == release.manifestHash else { throw ReleaseError.immutableConflict }
        let state = State(active: staged.accepted, highestAccepted: staged.accepted)
        try writeAtomically(JSONEncoder().encode(state), to: root.appendingPathComponent("active.json"))
    }

    private func load(id: String, trust: ReleaseTrust, previous: AcceptedRelease?) throws -> VerifiedRelease {
        guard ReleaseTrust.matches(id, "^[a-z0-9][a-z0-9._-]{2,95}$") else { throw ReleaseError.unsafeStorage }
        let directory = root.appendingPathComponent("releases", isDirectory: true).appendingPathComponent(id, isDirectory: true)
        return try ReleaseVerifier.verify(
            rawManifest: read(directory.appendingPathComponent("manifest.payload.json"), limit: ReleaseVerifier.manifestLimit),
            signature: read(directory.appendingPathComponent("manifest.sig"), limit: 64),
            bloomPlist: read(directory.appendingPathComponent("bloom.plist"), limit: ReleaseVerifier.artifactLimit),
            catalogData: read(directory.appendingPathComponent("catalog.json"), limit: ReleaseVerifier.artifactLimit),
            trust: trust, previous: previous
        )
    }

    private func state() throws -> State? {
        let url = root.appendingPathComponent("active.json")
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let raw = try read(url, limit: 8_192)
        let object = try StrictJSON.object(raw, limit: 8_192)
        try StrictJSON.keys(object, ["active", "highestAccepted"])
        for key in ["active", "highestAccepted"] {
            guard let value = object[key] as? [String: Any] else { throw ReleaseError.unsafeStorage }
            try StrictJSON.keys(value, ["channel", "sequence", "releaseId", "manifestHash"])
        }
        return try JSONDecoder().decode(State.self, from: raw)
    }

    private func read(_ url: URL, limit: Int) throws -> Data {
        try requireInsideRoot(url)
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        guard attributes[.type] as? FileAttributeType == .typeRegular,
              let size = attributes[.size] as? NSNumber, size.intValue > 0, size.intValue <= limit
        else { throw ReleaseError.unsafeStorage }
        let data = try Data(contentsOf: url, options: [.mappedIfSafe])
        guard data.count <= limit else { throw ReleaseError.oversizedData }
        return data
    }

    private func requireInsideRoot(_ url: URL) throws {
        let normalized = url.standardizedFileURL
        guard normalized.path.hasPrefix(root.path + "/"),
              normalized.resolvingSymlinksInPath() == normalized else { throw ReleaseError.unsafeStorage }
    }

    private func writeAtomically(_ data: Data, to url: URL) throws {
        try requireInsideRoot(url)
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: url, options: .atomic)
        #endif
    }
}
