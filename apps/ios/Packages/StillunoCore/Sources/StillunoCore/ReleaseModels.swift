import Foundation

public enum ReleaseError: Error, LocalizedError, Equatable, Sendable {
    case invalidConfiguration
    case invalidJSON
    case duplicateKey
    case unexpectedFields
    case untrustedSigningKey
    case invalidSignature
    case invalidManifest
    case incompatibleBuild
    case wrongChannel
    case replay
    case forbiddenOrigin
    case exampleRelease
    case oversizedData
    case artifactMismatch
    case invalidBloom
    case invalidCatalog
    case missingActiveRelease
    case immutableConflict
    case unsafeStorage
    case invalidResponse

    public var errorDescription: String? { "Stilluno: \(String(describing: self))" }
}

public struct ReleaseManifest: Codable, Sendable, Equatable {
    public struct PIR: Codable, Sendable, Equatable {
        public let serverOrigin: String
        public let issuerOrigin: String
    }
    public struct Artifact: Codable, Sendable, Equatable {
        public let url: String
        public let sha256: String
        public let bytes: Int
    }
    public struct Artifacts: Codable, Sendable, Equatable {
        public let bloom: Artifact
        public let catalog: Artifact
    }
    public let schemaVersion: Int
    public let exampleOnly: Bool
    public let channel: String
    public let sequence: Int64
    public let releaseId: String
    public let engineProfile: String
    public let datasetHash: String
    public let minClientBuild: Int
    public let pirDeploymentRef: String
    public let pir: PIR
    public let artifacts: Artifacts
    public let issuedAt: String
    public let signingKeyId: String
    public let compilerRevision: String
    public let sourceSnapshotHash: String
}

public struct ReleaseTrust: Sendable {
    public let channel: String
    public let clientBuild: Int
    public let pirOrigin: String
    public let issuerOrigin: String
    public let artifactOrigins: Set<String>
    public let signingKeys: [String: Data]

    public init(channel: String, clientBuild: Int, pirOrigin: String, issuerOrigin: String,
                artifactOrigins: Set<String>, signingKeys: [String: Data]) throws {
        guard ["development", "beta", "production"].contains(channel), clientBuild > 0,
              Self.isOrigin(pirOrigin), Self.isOrigin(issuerOrigin),
              !artifactOrigins.isEmpty, artifactOrigins.allSatisfy(Self.isOrigin),
              !signingKeys.isEmpty,
              signingKeys.allSatisfy({ Self.matches($0.key, "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$") && $0.value.count == 32 })
        else { throw ReleaseError.invalidConfiguration }
        self.channel = channel
        self.clientBuild = clientBuild
        self.pirOrigin = pirOrigin
        self.issuerOrigin = issuerOrigin
        self.artifactOrigins = artifactOrigins
        self.signingKeys = signingKeys
    }

    public static func matches(_ value: String, _ pattern: String) -> Bool {
        guard let range = value.range(of: pattern, options: .regularExpression) else { return false }
        return range == value.startIndex..<value.endIndex
    }

    public static func isOrigin(_ value: String) -> Bool {
        guard value.count <= 253,
              matches(value, "^https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$"),
              let host = URL(string: value)?.host,
              host != "example.com", host != "example.org", host != "example.net",
              !host.hasSuffix(".example.com"), !host.hasSuffix(".example.org"), !host.hasSuffix(".example.net"),
              !host.hasSuffix(".invalid"), !host.hasSuffix(".localhost"), !host.hasSuffix(".local"),
              !host.hasSuffix(".test"), !host.hasSuffix(".example"), !host.hasSuffix(".internal"),
              host != "home.arpa", !host.hasSuffix(".home.arpa")
        else { return false }
        return true
    }
}

public struct AcceptedRelease: Codable, Sendable, Equatable {
    public let channel: String
    public let sequence: Int64
    public let releaseId: String
    public let manifestHash: String

    public init(channel: String, sequence: Int64, releaseId: String, manifestHash: String) {
        self.channel = channel
        self.sequence = sequence
        self.releaseId = releaseId
        self.manifestHash = manifestHash
    }
}

public struct SupportCatalog: Codable, Sendable, Equatable {
    public struct Entry: Codable, Sendable, Equatable, Identifiable {
        public let id: String
        public let name: String
        public let appVersion: String
        public let scenario: String
        public let lastVerifiedAt: String
        public let limitations: [String]
    }
    public let schemaVersion: Int
    public let releaseId: String
    public let entries: [Entry]
}

public struct BloomPayload: Sendable, Equatable {
    public let data: Data
    public let bitCount: Int
    public let hashCount: Int
    public let murmurSeed: UInt32
}

public struct StoredPrefilter: Sendable {
    public let tag: String
    public let bloom: BloomPayload
}

public struct VerifiedRelease: Sendable {
    public let manifest: ReleaseManifest
    public let rawManifest: Data
    public let signature: Data
    public let bloomPlist: Data
    public let catalogData: Data
    public let bloom: BloomPayload
    public let catalog: SupportCatalog
    public let manifestHash: String

    public var accepted: AcceptedRelease {
        AcceptedRelease(channel: manifest.channel, sequence: manifest.sequence,
                        releaseId: manifest.releaseId, manifestHash: manifestHash)
    }
}
