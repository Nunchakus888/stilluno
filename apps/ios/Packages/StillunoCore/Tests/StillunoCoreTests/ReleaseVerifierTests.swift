import CryptoKit
import Foundation
import XCTest
@testable import StillunoCore

final class ReleaseVerifierTests: XCTestCase {
    func testSignedReleaseAndOfficialBloomGolden() throws {
        let fixture = try Fixture()
        let release = try fixture.verified()
        XCTAssertEqual(release.bloom.bitCount, 144)
        XCTAssertEqual(release.bloom.hashCount, 10)
        XCTAssertEqual(release.bloom.murmurSeed, 1_267_652_889)
        XCTAssertEqual(release.bloom.data.base64EncodedString(), "JGguOvZzlBEHYkUWJC5vw/eH")
        XCTAssertTrue(release.catalog.entries.isEmpty)
    }

    func testSignatureUsesOriginalBytesAndRejectsTampering() throws {
        let fixture = try Fixture()
        var changed = fixture.raw
        changed.append(10)
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(changed, signature: fixture.signature, trust: fixture.trust)) {
            XCTAssertEqual($0 as? ReleaseError, .invalidSignature)
        }
        var signature = fixture.signature
        signature[0] ^= 1
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(fixture.raw, signature: signature, trust: fixture.trust))
    }

    func testDuplicateAndEscapedDuplicateKeysAreRejected() throws {
        let duplicate = Data(#"{"signingKeyId":"a","signing\u004beyId":"b"}"#.utf8)
        XCTAssertThrowsError(try StrictJSON.object(duplicate, limit: 1_024)) {
            XCTAssertEqual($0 as? ReleaseError, .duplicateKey)
        }
        XCTAssertThrowsError(try StrictJSON.object(Data(#"{"x":{"a":1,"a":2}}"#.utf8), limit: 1_024))
        XCTAssertThrowsError(try StrictJSON.object(Data("{\"x\":".utf8) + Data(String(repeating: "[", count: 20).utf8) + Data("0".utf8) + Data(String(repeating: "]", count: 20).utf8) + Data("}".utf8), limit: 1_024))
    }

    func testUnexpectedFieldsAndOversizedManifestAreRejected() throws {
        var fixture = try Fixture()
        fixture.object["downloadNewKeyFrom"] = "https://untrusted.stilluno.dev/key"
        let changed = try fixture.resigned()
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(changed.raw, signature: changed.signature, trust: fixture.trust)) {
            XCTAssertEqual($0 as? ReleaseError, .unexpectedFields)
        }
        XCTAssertThrowsError(try StrictJSON.object(Data(repeating: 32, count: 65_537), limit: 65_536))
    }

    func testReplayAndSameSequenceMutationAreRejected() throws {
        let first = try Fixture(sequence: 2)
        let accepted = try first.verified().accepted
        XCTAssertNoThrow(try ReleaseVerifier.verifyManifest(first.raw, signature: first.signature, trust: first.trust, previous: accepted))
        var lower = first
        lower.object["sequence"] = 1
        let rollback = try lower.resigned()
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(rollback.raw, signature: rollback.signature, trust: first.trust, previous: accepted)) {
            XCTAssertEqual($0 as? ReleaseError, .replay)
        }
        lower.object["sequence"] = 2
        lower.object["pirDeploymentRef"] = "changed-deployment"
        let conflict = try lower.resigned()
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(conflict.raw, signature: conflict.signature, trust: first.trust, previous: accepted))
    }

    func testOriginArtifactPathChannelAndMinimumBuildConstraints() throws {
        var fixture = try Fixture()
        fixture.object["pir"] = ["serverOrigin": "https://different.stilluno.dev", "issuerOrigin": "https://issuer.stilluno.dev"]
        var changed = try fixture.resigned()
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(changed.raw, signature: changed.signature, trust: fixture.trust)) {
            XCTAssertEqual($0 as? ReleaseError, .forbiddenOrigin)
        }
        fixture = try Fixture()
        fixture.object["channel"] = "production"
        changed = try fixture.resigned()
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(changed.raw, signature: changed.signature, trust: fixture.trust))
        fixture = try Fixture()
        fixture.object["minClientBuild"] = 2
        changed = try fixture.resigned()
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(changed.raw, signature: changed.signature, trust: fixture.trust)) {
            XCTAssertEqual($0 as? ReleaseError, .incompatibleBuild)
        }
        for url in [
            "https://cdn.stilluno.dev/releases/test-001/../bloom.plist",
            "https://cdn.stilluno.dev/releases/another-release/bloom.plist",
            "https://evil.stilluno.dev/releases/test-001/bloom.plist",
            "https://cdn.stilluno.dev/releases/test-001/%2fsecret",
            "https://cdn.stilluno.dev/releases/test-001/bloom.plist\n"
        ] {
            XCTAssertThrowsError(try ReleaseVerifier.validateArtifactURL(url, releaseID: "test-001", trust: fixture.trust))
        }
    }

    func testExamplesAndPlaceholderConfigurationCannotActivate() throws {
        var fixture = try Fixture()
        fixture.object["exampleOnly"] = true
        let example = try fixture.resigned()
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(example.raw, signature: example.signature, trust: fixture.trust)) {
            XCTAssertEqual($0 as? ReleaseError, .exampleRelease)
        }
        for origin in ["https://pir.example.invalid", "https://example.com", "https://pir.localhost", "https://pir.test", "https://pir.example", "http://pir.stilluno.dev", "https://pir.stilluno.dev/path", "https://pir.stilluno.dev:443", "https://pir.stilluno.dev\n"] {
            XCTAssertFalse(ReleaseTrust.isOrigin(origin), origin)
        }
    }

    func testArtifactTamperingBloomParametersAndCatalogReleaseID() throws {
        let fixture = try Fixture()
        let release = try fixture.verified()
        XCTAssertThrowsError(try ReleaseVerifier.verifyArtifact(fixture.bloom + Data([0]), descriptor: release.manifest.artifacts.bloom))
        var envelope = Fixture.goldenEnvelope
        envelope["byteCount"] = 999
        let invalid = try PropertyListSerialization.data(fromPropertyList: envelope, format: .xml, options: 0)
        XCTAssertThrowsError(try ReleaseVerifier.decodeBloom(invalid))
        envelope = Fixture.goldenEnvelope
        envelope["murmurSeed"] = UInt64(UInt32.max) + 1
        XCTAssertThrowsError(try ReleaseVerifier.decodeBloom(PropertyListSerialization.data(fromPropertyList: envelope, format: .binary, options: 0)))
        XCTAssertThrowsError(try ReleaseVerifier.decodeCatalog(fixture.catalog, releaseID: "wrong-release"))
    }

    func testFutureTimestampUntrustedKeyAndBloomPaddingAreRejected() throws {
        var fixture = try Fixture()
        fixture.object["issuedAt"] = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3_600))
        var changed = try fixture.resigned()
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(changed.raw, signature: changed.signature, trust: fixture.trust))
        fixture.object["signingKeyId"] = "key-not-installed-in-client"
        changed = try fixture.resigned()
        XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(changed.raw, signature: changed.signature, trust: fixture.trust)) {
            XCTAssertEqual($0 as? ReleaseError, .untrustedSigningKey)
        }
        var envelope = Fixture.goldenEnvelope
        envelope["bitCount"] = 143
        var bytes = Data(base64Encoded: "JGguOvZzlBEHYkUWJC5vw/eH")!
        bytes[bytes.count - 1] |= 0x80
        envelope["data"] = bytes
        XCTAssertThrowsError(try ReleaseVerifier.decodeBloom(PropertyListSerialization.data(fromPropertyList: envelope, format: .binary, options: 0)))
    }

    func testStagingDoesNotChangeActivePointerAndCannotRollBack() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("stilluno-test-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try AtomicReleaseStore(root: root)
        let one = try Fixture(sequence: 1, id: "test-001")
        let first = try one.verified()
        try store.stage(first)
        XCTAssertNil(try store.loadActive(trust: one.trust))
        try store.activate(first, trust: one.trust)
        XCTAssertEqual(try store.loadActive(trust: one.trust)?.manifest.sequence, 1)

        // Share the signing key so both versions belong to one trust domain.
        let two = try Fixture(sequence: 2, id: "test-002", key: one.key)
        let second = try two.verified()
        try store.stage(second)
        XCTAssertEqual(try store.loadActive(trust: one.trust)?.manifest.sequence, 1)
        try store.activate(second, trust: one.trust)
        XCTAssertEqual(try store.loadActive(trust: one.trust)?.manifest.sequence, 2)
        XCTAssertEqual(try store.highestAccepted()?.sequence, 2)
        XCTAssertThrowsError(try store.activate(first, trust: one.trust))
    }

    func testDiscoveryNeverUsesRemoteURLHints() throws {
        let raw = Data(#"{"schemaVersion":1,"channel":"development","releaseId":"test-001","sequence":9,"manifestUrl":"https://evil.invalid/manifest","signatureUrl":"https://evil.invalid/signature"}"#.utf8)
        XCTAssertEqual(try ReleaseVerifier.discoveryReleaseID(raw, channel: "development"), "test-001")
        XCTAssertThrowsError(try ReleaseVerifier.discoveryReleaseID(raw, channel: "production"))
    }

    /// CI creates this fixture with the real Node compiler/signing CLI. This test
    /// is skipped only when neither integration environment variable is present.
    func testNodeReleaseWireCompatibility() throws {
        let environment = ProcessInfo.processInfo.environment
        guard environment["STILLUNO_TEST_RELEASE_DIR"] != nil || environment["STILLUNO_TEST_PUBLIC_KEY_PATH"] != nil else {
            throw XCTSkip("Set STILLUNO_TEST_RELEASE_DIR and STILLUNO_TEST_PUBLIC_KEY_PATH to verify the Node-generated release.")
        }
        let directory = try XCTUnwrap(environment["STILLUNO_TEST_RELEASE_DIR"])
        let keyPath = try XCTUnwrap(environment["STILLUNO_TEST_PUBLIC_KEY_PATH"])
        let root = URL(fileURLWithPath: directory, isDirectory: true)
        let raw = try Data(contentsOf: root.appendingPathComponent("manifest.payload.json"))
        let signature = try Data(contentsOf: root.appendingPathComponent("manifest.sig"))
        let publicKeyData = try Data(contentsOf: URL(fileURLWithPath: keyPath))
        XCTAssertEqual(publicKeyData.count, 32)
        XCTAssertEqual(signature.count, 64)
        let publicKey = try Curve25519.Signing.PublicKey(rawRepresentation: publicKeyData)
        XCTAssertTrue(publicKey.isValidSignature(signature, for: raw), "Node signature must verify over original manifest bytes in CryptoKit")
        _ = try StrictJSON.object(raw, limit: ReleaseVerifier.manifestLimit)
        let manifest = try JSONDecoder().decode(ReleaseManifest.self, from: raw)
        let bloom = try Data(contentsOf: root.appendingPathComponent("bloom.plist"))
        let catalog = try Data(contentsOf: root.appendingPathComponent("catalog.json"))
        try ReleaseVerifier.verifyArtifact(bloom, descriptor: manifest.artifacts.bloom)
        try ReleaseVerifier.verifyArtifact(catalog, descriptor: manifest.artifacts.catalog)
        XCTAssertFalse(try ReleaseVerifier.decodeBloom(bloom).data.isEmpty)
        XCTAssertEqual(try ReleaseVerifier.decodeCatalog(catalog, releaseID: manifest.releaseId).releaseId, manifest.releaseId)
        if manifest.exampleOnly {
            let trust = try ReleaseTrust(channel: "development", clientBuild: 1,
                                         pirOrigin: "https://pir.stilluno.dev", issuerOrigin: "https://issuer.stilluno.dev",
                                         artifactOrigins: ["https://cdn.stilluno.dev"], signingKeys: [manifest.signingKeyId: publicKeyData])
            XCTAssertThrowsError(try ReleaseVerifier.verifyManifest(raw, signature: signature, trust: trust)) {
                XCTAssertEqual($0 as? ReleaseError, .exampleRelease)
            }
        } else {
            let artifactHost = try XCTUnwrap(URL(string: manifest.artifacts.bloom.url)?.host)
            let trust = try ReleaseTrust(channel: manifest.channel, clientBuild: manifest.minClientBuild,
                                         pirOrigin: manifest.pir.serverOrigin, issuerOrigin: manifest.pir.issuerOrigin,
                                         artifactOrigins: ["https://" + artifactHost], signingKeys: [manifest.signingKeyId: publicKeyData])
            _ = try ReleaseVerifier.verify(rawManifest: raw, signature: signature, bloomPlist: bloom, catalogData: catalog, trust: trust)
        }
    }
}

private struct Fixture {
    let key: Curve25519.Signing.PrivateKey
    let trust: ReleaseTrust
    let bloom: Data
    let catalog: Data
    var object: [String: Any]
    let raw: Data
    let signature: Data

    // Apple's supplied SwiftBloomFilterTests.swift golden vector. No network
    // requests are made to any hostname in this test suite.
    static var goldenEnvelope: [String: Any] {
        ["data": Data(base64Encoded: "JGguOvZzlBEHYkUWJC5vw/eH")!, "itemCount": 10,
         "falsePositiveTolerance": 0.001, "murmurSeed": 1_267_652_889,
         "bitCount": 144, "byteCount": 18, "hashCount": 10]
    }

    init(sequence: Int = 1, id: String = "test-001", key: Curve25519.Signing.PrivateKey = .init()) throws {
        self.key = key
        trust = try ReleaseTrust(channel: "development", clientBuild: 1,
                                 pirOrigin: "https://pir.stilluno.dev", issuerOrigin: "https://issuer.stilluno.dev",
                                 artifactOrigins: ["https://cdn.stilluno.dev"], signingKeys: ["test-key": key.publicKey.rawRepresentation])
        bloom = try PropertyListSerialization.data(fromPropertyList: Self.goldenEnvelope, format: .xml, options: 0)
        catalog = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "releaseId": id, "entries": []])
        object = [
            "schemaVersion": 1, "exampleOnly": false, "channel": "development", "sequence": sequence,
            "releaseId": id, "engineProfile": "apple-ios26-default-v1", "datasetHash": String(repeating: "a", count: 64),
            "minClientBuild": 1, "pirDeploymentRef": "test-deployment", "pir": ["serverOrigin": trust.pirOrigin, "issuerOrigin": trust.issuerOrigin],
            "artifacts": [
                "bloom": ["url": "https://cdn.stilluno.dev/releases/\(id)/bloom.plist", "sha256": ReleaseVerifier.sha256(bloom), "bytes": bloom.count],
                "catalog": ["url": "https://cdn.stilluno.dev/releases/\(id)/catalog.json", "sha256": ReleaseVerifier.sha256(catalog), "bytes": catalog.count]
            ],
            "issuedAt": ISO8601DateFormatter().string(from: Date().addingTimeInterval(-60)), "signingKeyId": "test-key",
            "compilerRevision": String(repeating: "b", count: 40), "sourceSnapshotHash": String(repeating: "c", count: 64)
        ]
        raw = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
        signature = try key.signature(for: raw)
    }

    func resigned() throws -> (raw: Data, signature: Data) {
        let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
        return (data, try key.signature(for: data))
    }

    func verified() throws -> VerifiedRelease {
        try ReleaseVerifier.verify(rawManifest: raw, signature: signature, bloomPlist: bloom, catalogData: catalog, trust: trust)
    }
}
