# Third-party notices

Stilluno's original source has not been assigned a repository-wide open-source license yet. This does not change the licenses for the third-party components below. Public source visibility alone does not grant a general redistribution license for original Stilluno code.

## Apple Filtering Traffic by URL sample

`packages/rules/src/bloom.ts` adapts the algorithm and serialized field format from Apple's SwiftBloomFilter sample. Tests retain a small official golden fixture as identified alongside that fixture.

- Source: <https://developer.apple.com/documentation/networkextension/filtering-traffic-by-url>
- Fixed archive: <https://docs-assets.developer.apple.com/published/ab6517c07cf8/FilteringTrafficByURL.zip>
- SHA-256: `f77eb013b334790a6e42c44f529170119588d2c90f9cc97a7b44d6519cd310d2`
- Copyright © 2026 Apple Inc.
- The complete sample license is retained in [Apple-Sample-Code.txt](packages/rules/licenses/Apple-Sample-Code.txt).

This is a TypeScript implementation checked against reference data; the local Node compiler is not Apple's CLI executable.

## Apple PIR service and homomorphic encryption

The development wrapper fetches the upstream repositories and their committed dependency locks at fixed revisions listed in [infra/pir/upstream-lock.json](infra/pir/upstream-lock.json). The upstream sources retain their own LICENSE and NOTICE files and are not vendored as Stilluno source.

- <https://github.com/apple/pir-service-example> — Apache-2.0.
- <https://github.com/apple/swift-homomorphic-encryption> — Apache-2.0.

The official service is a development reference and needs further work for production deployment. Distributing built upstream binaries requires preserving applicable license and notice obligations.

## Apple App Store Server Library

`services/control` depends on `@apple/app-store-server-library` 3.1.0 (MIT), pinned by the npm lockfile. Transitive dependencies retain their individual licenses.

- <https://github.com/apple/app-store-server-library-node>

## Other npm dependencies

`ajv`, `ajv-formats`, and `tldts` are runtime dependencies of the rule compiler. TypeScript and Node type definitions are development dependencies. Exact versions, resolved packages and integrity hashes are recorded in `package-lock.json`; license texts remain in the installed packages.

## Phosphor

Phosphor was inspected as a client architecture reference at revision `5279b196045f6a584b126a4e94437f5539ec8f33`.

- <https://github.com/victorantos/Phosphor> — MIT; its brand and built-in rule sources require separate consideration.

Stilluno uses its own product identity. This repository does not import Phosphor's built-in rule lists, assets, payment configuration or deployment secrets. Source copied or adapted from that repository, if added later, must retain the appropriate notice and be identified here.

## Rule data

No third-party advertising blocklist is licensed by this file. Rule inputs must carry their own source, authorization basis and evidence records. The bundled examples are deliberately synthetic and unverified.
