import Foundation
import NetworkExtension
import Observation
import StillunoCore

@MainActor
@Observable
final class FilterController {
    enum SystemStatus: String { case unknown, invalid, stopped, starting, running, stopping }
    private(set) var systemStatus: SystemStatus = .unknown
    private(set) var systemEnabled = false
    private(set) var desiredEnabled = false
    private(set) var isBusy = false
    private(set) var isConfigured = false
    private(set) var release: VerifiedRelease?
    private(set) var lastErrorCode: String?
    private(set) var lastDisconnectCode: String?
    private(set) var lastCheckedAt: Date?
    private(set) var hasStarted = false
    private var configuration: RuntimeConfiguration?
    private var operation: Task<Void, Never>?
    private var statusObserver: Task<Void, Never>?
    private var configurationObserver: Task<Void, Never>?

    var isRunning: Bool { isConfigured && release != nil && systemEnabled && systemStatus == .running }
    var catalog: [SupportCatalog.Entry] { release?.catalog.entries ?? [] }

    func start() async {
        guard !hasStarted else { if !isBusy { await refreshSystem() }; return }
        hasStarted = true
        do {
            let loaded = try RuntimeConfiguration.load()
            _ = try loaded.requireDevelopmentAuthentication()
            configuration = loaded
            release = try loaded.store().loadActive(trust: loaded.trust)
            isConfigured = true
        } catch {
            isConfigured = false
            // Unconfigured builds are an expected, visible state, not protection.
        }
        await refreshSystem()
        desiredEnabled = systemEnabled
        statusObserver = Task { @MainActor [weak self] in
            for await status in NEURLFilterManager.shared.handleStatusChange() {
                guard !Task.isCancelled else { return }
                self?.apply(status)
                await self?.refreshDisconnectError()
            }
        }
        configurationObserver = Task { @MainActor [weak self] in
            for await _ in NEURLFilterManager.shared.handleConfigChange() {
                guard !Task.isCancelled else { return }
                guard self?.isBusy == false else { continue }
                await self?.refreshSystem()
                if self?.isBusy == false { self?.desiredEnabled = self?.systemEnabled ?? false }
            }
        }
    }

    func requestEnabled(_ enabled: Bool) {
        guard !enabled || isConfigured else { return }
        desiredEnabled = enabled
        let previous = operation
        previous?.cancel()
        isBusy = true
        operation = Task { @MainActor [weak self] in
            // Preference writes are serial even if Pause is tapped during a fetch.
            await previous?.value
            guard !Task.isCancelled, let self else { return }
            self.isBusy = true
            self.lastErrorCode = nil
            defer { self.isBusy = false }
            do {
                if enabled { try await self.enablePreparedRelease() }
                else { try await self.pauseSystem() }
            } catch is CancellationError {
                // A newer user action owns the next preference write.
            } catch {
                self.lastErrorCode = Self.errorCode(error)
            }
            await self.refreshSystem()
        }
    }

    func requestUpdate() {
        guard isConfigured, !isBusy else { return }
        isBusy = true
        operation = Task { @MainActor [weak self] in
            guard let self else { return }
            self.isBusy = true
            self.lastErrorCode = nil
            defer { self.isBusy = false }
            do {
                try await self.installLatest()
                if self.desiredEnabled {
                    try Task.checkCancellation()
                    try await self.enablePreparedRelease()
                }
            } catch is CancellationError {
            } catch {
                self.lastErrorCode = Self.errorCode(error)
            }
            await self.refreshSystem()
        }
    }

    func foreground() async {
        guard hasStarted else { await start(); return }
        guard !isBusy else { return }
        await refreshSystem()
        if !isBusy { desiredEnabled = systemEnabled }
    }

    private func installLatest() async throws {
        guard let configuration else { throw ReleaseError.invalidConfiguration }
        let wasSystemEnabled = systemEnabled
        let store = try configuration.store()
        let fetched = try await ReleaseDownloader(configuration: configuration).fetch(previous: store.highestAccepted())
        try Task.checkCancellation()
        try store.stage(fetched)
        // Keep the old release while downloading. Stop the filter before the
        // local pointer changes; this deliberately trades a brief gap for a
        // controlled transition. Server/client atomicity remains unproven.
        try await NEURLFilterManager.shared.loadFromPreferences()
        // A Settings-side pause observed before our own preference writes wins.
        if wasSystemEnabled && !NEURLFilterManager.shared.isEnabled { desiredEnabled = false }
        if NEURLFilterManager.shared.isEnabled { try await pauseSystem() }
        try Task.checkCancellation()
        try store.activate(fetched, trust: configuration.trust)
        release = try store.loadActive(trust: configuration.trust)
        lastCheckedAt = Date()
    }

    private func enablePreparedRelease() async throws {
        guard let configuration else { throw ReleaseError.invalidConfiguration }
        let token = try configuration.requireDevelopmentAuthentication()
        if release == nil { try await installLatest() }
        try Task.checkCancellation()
        guard desiredEnabled,
              let verified = try configuration.store().loadActive(trust: configuration.trust)
        else { throw CancellationError() }
        release = verified
        let manager = NEURLFilterManager.shared
        try await manager.loadFromPreferences()
        try Task.checkCancellation()
        if manager.isEnabled { try await pauseSystem() }
        guard let pirURL = URL(string: configuration.trust.pirOrigin),
              let issuerURL = URL(string: configuration.trust.issuerOrigin)
        else { throw ReleaseError.invalidConfiguration }
        try manager.setConfiguration(pirServerURL: pirURL, pirPrivacyPassIssuerURL: issuerURL,
                                     pirAuthenticationToken: token,
                                     controlProviderBundleIdentifier: configuration.extensionBundleID)
        manager.localizedDescription = "Stilluno"
        manager.shouldFailClosed = false
        manager.prefilterFetchInterval = 21_600
        manager.isEnabled = false
        try await manager.saveToPreferences()
        try Task.checkCancellation()
        try await manager.refreshPIRParameters()
        try await manager.resetPIRCache()
        try Task.checkCancellation()
        guard desiredEnabled else { throw CancellationError() }
        manager.isEnabled = true
        // Observe actual persisted state below; never infer success from an
        // in-memory assignment to isEnabled.
        try await manager.saveToPreferences()
    }

    private func pauseSystem() async throws {
        let manager = NEURLFilterManager.shared
        try await manager.loadFromPreferences()
        manager.isEnabled = false
        try await manager.saveToPreferences()
        for _ in 0..<40 {
            let status = await manager.status
            apply(status)
            if systemStatus == .stopped || systemStatus == .invalid { return }
            try await Task.sleep(for: .milliseconds(250))
        }
        throw ReleaseError.invalidResponse
    }

    private func refreshSystem() async {
        let manager = NEURLFilterManager.shared
        do {
            try await manager.loadFromPreferences()
            systemEnabled = manager.isEnabled
            apply(await manager.status)
            await refreshDisconnectError()
        } catch {
            systemStatus = .unknown
            lastErrorCode = Self.errorCode(error)
        }
    }

    private func refreshDisconnectError() async {
        // Apple says this can be historical; show it as such in diagnostics.
        if let error = await NEURLFilterManager.shared.lastDisconnectError {
            lastDisconnectCode = Self.errorCode(error)
        }
    }

    private func apply(_ status: NEURLFilterManager.Status) {
        switch status {
        case .invalid: systemStatus = .invalid
        case .stopped: systemStatus = .stopped
        case .starting: systemStatus = .starting
        case .running: systemStatus = .running
        case .stopping: systemStatus = .stopping
        @unknown default: systemStatus = .unknown
        }
    }

    private static func errorCode(_ error: Error) -> String {
        if let releaseError = error as? ReleaseError { return String(describing: releaseError) }
        let value = error as NSError
        return "\(value.domain):\(value.code)"
    }

    var diagnostics: String {
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"
        return """
        Stilluno diagnostics v1
        clientBuild: \(build)
        system: \(ProcessInfo.processInfo.operatingSystemVersionString)
        configured: \(isConfigured)
        desiredEnabled: \(desiredEnabled)
        systemEnabled: \(systemEnabled)
        observedSystemStatus: \(systemStatus.rawValue)
        releaseId: \(release?.manifest.releaseId ?? "none")
        sequence: \(release.map { String($0.manifest.sequence) } ?? "none")
        manifestSHA256: \(release?.manifestHash ?? "none")
        bloomTag: \(release?.manifest.artifacts.bloom.sha256 ?? "none")
        lastOperationError: \(lastErrorCode ?? "none")
        historicalDisconnectError: \(lastDisconnectCode ?? "none")
        updateScope: foreground-only
        crossEndpointAtomicity: unverified
        """
    }
}
