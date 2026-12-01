import ExtensionFoundation
import NetworkExtension
import StillunoCore

@main
final class FilterControlProvider: NEURLFilterControlProvider {
    required init() {}

    func start() async throws {
        let configuration = try RuntimeConfiguration.load()
        guard try configuration.store().loadPrefilter(trust: configuration.trust) != nil
        else { throw ReleaseError.missingActiveRelease }
    }

    func stop(reason: NEProviderStopReason) async throws {}

    func fetchPrefilter(existingPrefilterTag: String?) async throws -> NEURLFilterPrefilter? {
        let configuration = try RuntimeConfiguration.load()
        guard let release = try configuration.store().loadPrefilter(trust: configuration.trust)
        else { throw ReleaseError.missingActiveRelease }
        let tag = release.tag
        // nil means unchanged, never "the initial dataset is missing".
        guard tag != existingPrefilterTag else { return nil }
        return NEURLFilterPrefilter(data: .smallFilter(release.bloom.data), tag: tag,
                                    bitCount: release.bloom.bitCount, hashCount: release.bloom.hashCount,
                                    murmurSeed: release.bloom.murmurSeed)
    }
}
