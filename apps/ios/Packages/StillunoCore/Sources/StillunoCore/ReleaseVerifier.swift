import CryptoKit
import Foundation

public enum ReleaseVerifier {
    public static let manifestLimit = 65_536
    public static let artifactLimit = 1_048_576

    public static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    public static func verifyManifest(_ raw: Data, signature: Data, trust: ReleaseTrust,
                                      previous: AcceptedRelease? = nil, now: Date = Date()) throws -> ReleaseManifest {
        let object = try StrictJSON.object(raw, limit: manifestLimit)
        guard let keyID = object["signingKeyId"] as? String,
              let keyData = trust.signingKeys[keyID] else { throw ReleaseError.untrustedSigningKey }
        guard signature.count == 64,
              let key = try? Curve25519.Signing.PublicKey(rawRepresentation: keyData),
              key.isValidSignature(signature, for: raw) else { throw ReleaseError.invalidSignature }
        try validateManifestFields(object)
        let manifest = try JSONDecoder().decode(ReleaseManifest.self, from: raw)
        guard !manifest.exampleOnly else { throw ReleaseError.exampleRelease }
        guard manifest.channel == trust.channel else { throw ReleaseError.wrongChannel }
        guard manifest.minClientBuild <= trust.clientBuild else { throw ReleaseError.incompatibleBuild }
        guard manifest.schemaVersion == 1, manifest.engineProfile == "apple-ios26-default-v1",
              (1...9_007_199_254_740_991).contains(manifest.sequence), manifest.minClientBuild > 0,
              ReleaseTrust.matches(manifest.releaseId, "^[a-z0-9][a-z0-9._-]{2,95}$"),
              ReleaseTrust.matches(manifest.pirDeploymentRef, "^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$"),
              ReleaseTrust.matches(manifest.compilerRevision, "^[0-9a-f]{40}$"),
              manifest.compilerRevision != String(repeating: "0", count: 40),
              isDigest(manifest.datasetHash), isDigest(manifest.sourceSnapshotHash),
              let issued = timestamp(manifest.issuedAt), issued <= now.addingTimeInterval(300)
        else { throw ReleaseError.invalidManifest }
        guard manifest.pir.serverOrigin == trust.pirOrigin,
              manifest.pir.issuerOrigin == trust.issuerOrigin else { throw ReleaseError.forbiddenOrigin }
        for (artifact, filename) in [(manifest.artifacts.bloom, "bloom.plist"), (manifest.artifacts.catalog, "catalog.json")] {
            guard (1...artifactLimit).contains(artifact.bytes), isDigest(artifact.sha256)
            else { throw ReleaseError.invalidManifest }
            try validateArtifactURL(artifact.url, releaseID: manifest.releaseId, trust: trust)
            guard URL(string: artifact.url)?.path == "/releases/\(manifest.releaseId)/\(filename)"
            else { throw ReleaseError.forbiddenOrigin }
        }
        if let previous {
            guard previous.channel == manifest.channel,
                  manifest.sequence >= previous.sequence,
                  manifest.sequence != previous.sequence || sha256(raw) == previous.manifestHash
            else { throw ReleaseError.replay }
        }
        return manifest
    }

    public static func verify(rawManifest: Data, signature: Data, bloomPlist: Data, catalogData: Data,
                              trust: ReleaseTrust, previous: AcceptedRelease? = nil) throws -> VerifiedRelease {
        let manifest = try verifyManifest(rawManifest, signature: signature, trust: trust, previous: previous)
        try verifyArtifact(bloomPlist, descriptor: manifest.artifacts.bloom)
        try verifyArtifact(catalogData, descriptor: manifest.artifacts.catalog)
        let bloom = try decodeBloom(bloomPlist)
        let catalog = try decodeCatalog(catalogData, releaseID: manifest.releaseId)
        return VerifiedRelease(manifest: manifest, rawManifest: rawManifest, signature: signature,
                               bloomPlist: bloomPlist, catalogData: catalogData, bloom: bloom,
                               catalog: catalog, manifestHash: sha256(rawManifest))
    }

    public static func verifyArtifact(_ data: Data, descriptor: ReleaseManifest.Artifact) throws {
        guard data.count <= artifactLimit, data.count == descriptor.bytes,
              sha256(data) == descriptor.sha256 else { throw ReleaseError.artifactMismatch }
    }

    public static func decodeBloom(_ plist: Data) throws -> BloomPayload {
        guard !plist.isEmpty, plist.count <= artifactLimit else { throw ReleaseError.oversizedData }
        guard let object = try PropertyListSerialization.propertyList(from: plist, options: [], format: nil) as? [String: Any]
        else { throw ReleaseError.invalidBloom }
        try StrictJSON.keys(object, ["data", "itemCount", "falsePositiveTolerance", "murmurSeed", "bitCount", "byteCount", "hashCount"])
        struct Envelope: Decodable {
            let data: Data
            let itemCount: Int
            let falsePositiveTolerance: Double
            let murmurSeed: UInt32
            let bitCount: Int
            let byteCount: Int
            let hashCount: Int
        }
        let decoded = try PropertyListDecoder().decode(Envelope.self, from: plist)
        guard decoded.itemCount > 0, decoded.itemCount <= 10_000_000,
              decoded.falsePositiveTolerance > 0, decoded.falsePositiveTolerance < 1,
              (1...(artifactLimit * 8)).contains(decoded.bitCount),
              (1...64).contains(decoded.hashCount),
              decoded.byteCount == (decoded.bitCount + 7) / 8,
              decoded.data.count == decoded.byteCount else { throw ReleaseError.invalidBloom }
        let unusedBits = decoded.byteCount * 8 - decoded.bitCount
        if unusedBits > 0, let last = decoded.data.last, last >> (8 - unusedBits) != 0 {
            throw ReleaseError.invalidBloom
        }
        return BloomPayload(data: decoded.data, bitCount: decoded.bitCount,
                            hashCount: decoded.hashCount, murmurSeed: decoded.murmurSeed)
    }

    public static func decodeCatalog(_ raw: Data, releaseID: String) throws -> SupportCatalog {
        let object = try StrictJSON.object(raw, limit: artifactLimit)
        try StrictJSON.keys(object, ["schemaVersion", "releaseId", "entries"])
        guard let entries = object["entries"] as? [[String: Any]], entries.count <= 200
        else { throw ReleaseError.invalidCatalog }
        for entry in entries {
            try StrictJSON.keys(entry, ["id", "name", "appVersion", "scenario", "lastVerifiedAt", "limitations"])
        }
        let catalog = try JSONDecoder().decode(SupportCatalog.self, from: raw)
        guard catalog.schemaVersion == 1, catalog.releaseId == releaseID,
              Set(catalog.entries.map(\.id)).count == catalog.entries.count
        else { throw ReleaseError.invalidCatalog }
        for entry in catalog.entries {
            guard ReleaseTrust.matches(entry.id, "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$"),
                  !entry.name.isEmpty, entry.name.count <= 120,
                  !entry.appVersion.isEmpty, entry.appVersion.count <= 80,
                  !entry.scenario.isEmpty, entry.scenario.count <= 1_000,
                  timestamp(entry.lastVerifiedAt) != nil,
                  entry.limitations.count <= 20, entry.limitations.allSatisfy({ $0.count <= 1_000 })
            else { throw ReleaseError.invalidCatalog }
        }
        return catalog
    }

    public static func validateArtifactURL(_ string: String, releaseID: String, trust: ReleaseTrust) throws {
        guard string.count <= 2_048,
              ReleaseTrust.matches(string, "^https://[a-z0-9.-]+/releases/[a-zA-Z0-9._-]+/[a-zA-Z0-9._/-]+$"),
              let url = URL(string: string), let host = url.host,
              trust.artifactOrigins.contains("https://" + host),
              url.pathComponents.count >= 4, url.pathComponents[1] == "releases",
              url.pathComponents[2] == releaseID,
              !string.split(separator: "/", omittingEmptySubsequences: false).contains(where: { $0 == "." || $0 == ".." }),
              !url.path.contains("//") else { throw ReleaseError.forbiddenOrigin }
    }

    public static func discoveryReleaseID(_ raw: Data, channel: String) throws -> String {
        let object = try StrictJSON.object(raw, limit: 8_192)
        // URL and sequence hints are intentionally not trusted. The release ID
        // selects a path under the app's pinned origin, then signatures decide.
        struct Pointer: Decodable { let schemaVersion: Int; let channel: String; let releaseId: String }
        let pointer = try JSONDecoder().decode(Pointer.self, from: raw)
        guard Set(object.keys).isSubset(of: ["schemaVersion", "channel", "releaseId", "sequence", "manifestUrl", "signatureUrl"]),
              pointer.schemaVersion == 1, pointer.channel == channel,
              ReleaseTrust.matches(pointer.releaseId, "^[a-z0-9][a-z0-9._-]{2,95}$")
        else { throw ReleaseError.invalidManifest }
        return pointer.releaseId
    }

    private static func isDigest(_ string: String) -> Bool {
        ReleaseTrust.matches(string, "^[0-9a-f]{64}$") && string != String(repeating: "0", count: 64)
    }
    private static func timestamp(_ string: String) -> Date? {
        guard ReleaseTrust.matches(string, "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:\\d{2})$") else { return nil }
        let formatter = ISO8601DateFormatter()
        if string.contains(".") { formatter.formatOptions.insert(.withFractionalSeconds) }
        return formatter.date(from: string)
    }
    private static func validateManifestFields(_ object: [String: Any]) throws {
        try StrictJSON.keys(object, ["schemaVersion", "exampleOnly", "channel", "sequence", "releaseId", "engineProfile", "datasetHash", "minClientBuild", "pirDeploymentRef", "pir", "artifacts", "issuedAt", "signingKeyId", "compilerRevision", "sourceSnapshotHash"])
        guard let pir = object["pir"] as? [String: Any],
              let artifacts = object["artifacts"] as? [String: Any],
              let bloom = artifacts["bloom"] as? [String: Any], let catalog = artifacts["catalog"] as? [String: Any]
        else { throw ReleaseError.invalidManifest }
        try StrictJSON.keys(pir, ["serverOrigin", "issuerOrigin"])
        try StrictJSON.keys(artifacts, ["bloom", "catalog"])
        try StrictJSON.keys(bloom, ["url", "sha256", "bytes"])
        try StrictJSON.keys(catalog, ["url", "sha256", "bytes"])
    }
}
