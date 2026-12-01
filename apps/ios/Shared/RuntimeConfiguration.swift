import Foundation
import StillunoCore

/// Build-time trust roots are shared by both processes. The downloadable manifest
/// may choose an installed key ID, but cannot change these roots or service hosts.
struct RuntimeConfiguration: Sendable {
    let trust: ReleaseTrust
    let cdnOrigin: URL
    let appGroup: String
    let extensionBundleID: String
    let developmentToken: String
    let permitsDevelopmentToken: Bool

    static func load(bundle: Bundle = .main) throws -> RuntimeConfiguration {
        guard let values = bundle.object(forInfoDictionaryKey: "StillunoConfiguration") as? [String: Any],
              let channel = values["Channel"] as? String,
              let pir = values["PIRServerOrigin"] as? String,
              let issuer = values["IssuerOrigin"] as? String,
              let cdn = values["CDNOrigin"] as? String, ReleaseTrust.isOrigin(cdn), let cdnURL = URL(string: cdn),
              let group = values["AppGroup"] as? String, group.hasPrefix("group."), !group.contains("$("),
              let extensionID = values["ExtensionBundleIdentifier"] as? String, !extensionID.contains("$("),
              let keyID = values["SigningKeyID"] as? String,
              let keyString = values["SigningPublicKeyBase64"] as? String, let key = Data(base64Encoded: keyString),
              let versionString = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
              let build = Int(versionString),
              let staticPIR = bundle.object(forInfoDictionaryKey: "NSPIRConfiguration") as? [String: String],
              staticPIR["PIRServerURL"] == pir, staticPIR["PrivacyPassIssuerURL"] == issuer
        else { throw ReleaseError.invalidConfiguration }
        let trust = try ReleaseTrust(channel: channel, clientBuild: build, pirOrigin: pir, issuerOrigin: issuer,
                                     artifactOrigins: [cdn], signingKeys: [keyID: key])
        let token = values["DevelopmentPIRToken"] as? String ?? ""
        #if DEBUG
        let permits = (values["AllowDevelopmentToken"] as? String) == "YES" && channel == "development"
        #else
        let permits = false
        #endif
        return RuntimeConfiguration(trust: trust, cdnOrigin: cdnURL, appGroup: group,
                                    extensionBundleID: extensionID, developmentToken: token,
                                    permitsDevelopmentToken: permits)
    }

    func requireDevelopmentAuthentication() throws -> String {
        let trimmed = developmentToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard permitsDevelopmentToken, trimmed.count >= 32, trimmed.count <= 4_096,
              !trimmed.contains("$("), !trimmed.lowercased().contains("placeholder"),
              !trimmed.lowercased().contains("change-me"), !trimmed.lowercased().contains("changeme"),
              !trimmed.lowercased().contains("example"),
              trimmed.utf8.allSatisfy({ $0 >= 33 && $0 <= 126 })
        else { throw ReleaseError.invalidConfiguration }
        return trimmed
    }

    func store() throws -> AtomicReleaseStore {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
        else { throw ReleaseError.unsafeStorage }
        return try AtomicReleaseStore(root: container.appendingPathComponent("ManagedReleases", isDirectory: true)
            .appendingPathComponent(trust.channel, isDirectory: true))
    }
}
