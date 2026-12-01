import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, mkdir, symlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrivateKey, sign, generateKeyPairSync } from 'node:crypto';
import { build, loadAndVerifyBuild } from '../src/build.ts';
import { keygen, release, publicKeyFromBytes, verifyManifest, verifyRelease, assertOrigin } from '../src/release.ts';
import type { VerifyPolicy, ReleaseOptions } from '../src/release.ts';
import { jsonBytes } from '../src/json.ts';
import { readInside, safeRelative, sha256 } from '../src/files.ts';
import type { RuleRecord, ReleaseManifest } from '../src/types.ts';

const demoPath = new URL('../../../examples/demo-rule.json', import.meta.url);
async function temporary(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'stilluno-rules-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function prepared(t: TestContext) {
  const root = await temporary(t);
  const rules = join(root, 'demo.json');
  await writeFile(rules, await readFile(demoPath));
  await build({ rules, out: join(root, 'build'), channel: 'development' });
  await keygen(join(root, 'keys'));
  const options: ReleaseOptions = {
    build: join(root, 'build'), out: join(root, 'published'), channel: 'development',
    releaseId: 'demo-001', sequence: 1, artifactOrigin: 'https://rules.example.invalid',
    pirOrigin: 'https://pir.example.invalid', issuerOrigin: 'https://issuer.example.invalid',
    signingKeyId: 'local-development', privateKey: join(root, 'keys', 'private-key.pem'),
    compilerRevision: '1'.repeat(40), pirDeploymentRef: 'demo-local', minClientBuild: 1,
    issuedAt: '2026-01-01T00:00:00Z',
  };
  const policy: VerifyPolicy = {
    channel: 'development', artifactOrigin: options.artifactOrigin, pirOrigin: options.pirOrigin,
    issuerOrigin: options.issuerOrigin, clientBuild: 1, minimumSequence: 0,
    trustedKeys: new Map([[options.signingKeyId, publicKeyFromBytes(await readFile(join(root, 'keys', 'public-key.raw')))]]),
  };
  return { root, options, policy };
}

test('complete development build, raw-key signing, publication and verification', async t => {
  const { root, options, policy } = await prepared(t);
  const { releaseDirectory, manifest } = await release(options);
  assert.equal(JSON.stringify(await verifyRelease(releaseDirectory, policy)), JSON.stringify(manifest));
  assert.equal((await readFile(join(releaseDirectory, 'manifest.sig'))).length, 64);
  assert.equal((await readFile(join(root, 'keys', 'public-key.raw'))).length, 32);
  assert.equal((await stat(options.privateKey)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(join(releaseDirectory, 'catalog.json'), 'utf8')), { schemaVersion: 1, releaseId: 'demo-001', entries: [] });
  const pointer = JSON.parse(await readFile(join(options.out, 'channels', 'development.json'), 'utf8'));
  assert.equal(pointer.schemaVersion, 1); assert.equal(pointer.releaseId, manifest.releaseId);
  assert.equal(manifest.exampleOnly, true);
  assert.equal(manifest.artifacts.bloom.sha256, sha256(await readFile(join(releaseDirectory, 'bloom.plist'))));
  await assert.rejects(() => release({ ...options, releaseId: 'demo-002' }), /sequence must increase/);
  await release({ ...options, releaseId: 'demo-002', sequence: 2 });
  await assert.rejects(() => release({ ...options, sequence: 3 }), /EEXIST/);
});

test('signature verifies original bytes, rejecting whitespace tampering, wrong key and truncated signature', async t => {
  const { options, policy } = await prepared(t);
  const { releaseDirectory } = await release(options);
  const bytes = await readFile(join(releaseDirectory, 'manifest.payload.json'));
  const signature = await readFile(join(releaseDirectory, 'manifest.sig'));
  assert.throws(() => verifyManifest(Buffer.concat([bytes, Buffer.from(' ')]), signature, policy), /signature verification/);
  assert.throws(() => verifyManifest(bytes, signature.subarray(0, 63), policy), /64 raw bytes/);
  assert.throws(() => verifyManifest(bytes, signature, { ...policy, trustedKeys: new Map() }), /Untrusted/);
  assert.throws(() => verifyManifest(bytes, signature, { ...policy, trustedKeys: new Map([['local-development', generateKeyPairSync('ed25519').publicKey]]) }), /signature verification/);
});

test('valid signatures do not authorize sequence rollback, host changes, path traversal or incompatible clients', async t => {
  const { options, policy } = await prepared(t);
  const { manifest } = await release(options);
  const key = createPrivateKey(await readFile(options.privateKey));
  const check = (changed: ReleaseManifest, override: Partial<VerifyPolicy> = {}) => {
    const bytes = jsonBytes(changed);
    return verifyManifest(bytes, sign(null, bytes, key), { ...policy, ...override });
  };
  assert.throws(() => check(manifest, { minimumSequence: 1 }), /sequence/);
  assert.throws(() => check({ ...manifest, minClientBuild: 2 }), /Client build/);
  assert.throws(() => check({ ...manifest, pir: { ...manifest.pir, serverOrigin: 'https://attacker.example.com' } }), /fixed trusted/);
  assert.throws(() => check({ ...manifest, artifacts: { ...manifest.artifacts, bloom: { ...manifest.artifacts.bloom, url: 'https://attacker.example.com/releases/demo-001/bloom.plist' } } }), /origin or path/);
  assert.throws(() => check({ ...manifest, artifacts: { ...manifest.artifacts, bloom: { ...manifest.artifacts.bloom, url: `${policy.artifactOrigin}/releases/other-001/bloom.plist` } } }), /origin or path/);
  assert.throws(() => check({ ...manifest, artifacts: { ...manifest.artifacts, bloom: { ...manifest.artifacts.bloom, url: `${policy.artifactOrigin}/releases/demo-001/../bloom.plist` } } }), /schema/);
  assert.throws(() => check({ ...manifest, issuedAt: '2099-01-01T00:00:00Z' }), /future/);
  assert.throws(() => check({ ...manifest, channel: 'production' }, { channel: 'production' }), /schema/);
});

test('even signed duplicate manifest fields are rejected', async t => {
  const { options, policy } = await prepared(t);
  const { manifest } = await release(options);
  const key = createPrivateKey(await readFile(options.privateKey));
  const bytes = Buffer.from(JSON.stringify(manifest).replace('"sequence":1', '"sequence":1,"sequen\\u0063e":2'));
  assert.throws(() => verifyManifest(bytes, sign(null, bytes, key), policy), /duplicate/);
});

test('beta/production reject all reserved service origins even when configured as trusted', async t => {
  assert.throws(() => assertOrigin(`https://${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.dev`), /HTTPS DNS origin/);
  const { options, policy } = await prepared(t);
  const { manifest } = await release(options);
  const key = createPrivateKey(await readFile(options.privateKey));
  for (const channel of ['beta', 'production'] as const) {
    const artifactOrigin = 'https://rules.unit-test-fixture.dev';
    const realPolicy: VerifyPolicy = { ...policy, channel, artifactOrigin, pirOrigin: 'https://pir.unit-test-fixture.dev', issuerOrigin: 'https://issuer.unit-test-fixture.dev' };
    const shaped: ReleaseManifest = {
      ...manifest, channel, exampleOnly: false,
      pir: { serverOrigin: realPolicy.pirOrigin, issuerOrigin: realPolicy.issuerOrigin },
      artifacts: {
        bloom: { ...manifest.artifacts.bloom, url: `${artifactOrigin}/releases/demo-001/bloom.plist` },
        catalog: { ...manifest.artifacts.catalog, url: `${artifactOrigin}/releases/demo-001/catalog.json` },
      },
    };
    const bytes = jsonBytes(shaped);
    assert.doesNotThrow(() => verifyManifest(bytes, sign(null, bytes, key), realPolicy));
    for (const host of ['pir.invalid', 'pir.test', 'pir.example', 'pir.localhost', 'pir.local', 'pir.internal', 'pir.example.com', 'pir.example.net', 'pir.example.org', 'pir.home.arpa']) {
      const pirOrigin = `https://${host}`;
      const changed = jsonBytes({ ...shaped, pir: { ...shaped.pir, serverOrigin: pirOrigin } });
      assert.throws(() => verifyManifest(changed, sign(null, changed, key), { ...realPolicy, pirOrigin }), /schema|reserved/);
    }
  }
});

test('artifact tampering is rejected before plist/catalog use', async t => {
  const { options, policy } = await prepared(t);
  const { releaseDirectory } = await release(options);
  const path = join(releaseDirectory, 'bloom.plist');
  const original = await readFile(path);
  const changed = Buffer.from(original); changed[changed.length - 2] ^= 1;
  await writeFile(path, changed);
  await assert.rejects(() => verifyRelease(releaseDirectory, policy), /SHA-256/);
  await writeFile(path, Buffer.concat([original, Buffer.from('\n')]));
  await assert.rejects(() => verifyRelease(releaseDirectory, policy), /byte count/);
});

test('signer reconstructs a build; editing datasets, PIR or metadata cannot bypass rules', async t => {
  const { options } = await prepared(t);
  await assert.rejects(() => loadAndVerifyBuild(options.build, 'production'), /cannot be promoted/);
  const path = join(options.build, 'pir-input.txtpb');
  await writeFile(path, 'rows { keyword: "attacker.example.com" value: "1" }\n');
  await assert.rejects(() => release(options), /differs|size/);
});

test('path confinement refuses traversal and symlinks', async t => {
  const root = await temporary(t);
  for (const path of ['../private.pem', '/etc/passwd', 'a/../../b', 'a//b', 'a/%2e%2e/b', 'a\\b']) assert.throws(() => safeRelative(path));
  await mkdir(join(root, 'inside'));
  await writeFile(join(root, 'outside'), 'secret test bytes');
  await symlink(join(root, 'outside'), join(root, 'inside', 'link'));
  await assert.rejects(() => readInside(join(root, 'inside'), 'link', 1024), /Symlinks/);
});

test('production build requires reviewed evidence files and matching upstream bytes', async t => {
  // Synthetic records exercise validation only; this is not permission or a device report.
  const root = await temporary(t);
  const source = Buffer.from('Synthetic unit-test source; no real ad rule or license evidence.');
  const rule = JSON.parse(await readFile(demoPath, 'utf8')) as RuleRecord;
  Object.assign(rule, { exampleOnly: false, status: 'verified' });
  rule.match.keys = ['ads.unit-test-fixture.dev/splash'];
  rule.fixtures = { mustDeny: ['https://ads.unit-test-fixture.dev/splash'], mustAllow: ['https://ads.unit-test-fixture.dev/content'] };
  rule.provenance = [{ sourceId: 'synthetic.unit-test', sourceUrl: 'https://source.unit-test-fixture.dev/rule', sourceRevision: 'synthetic-test-only', contentSha256: sha256(source) }];
  rule.authorization = { status: 'approved', basis: 'self_authored', evidenceRef: 'reviews/authorization.txt', reviewedBy: 'test.review', reviewedAt: '2026-01-01T00:00:00Z' };
  rule.evidence = { status: 'passed', reportRef: 'reviews/report.txt', reviewedBy: 'test.review', lastTestedAt: '2026-01-01T00:00:00Z', testedOSVersions: ['synthetic-test-only'] };
  const rules = join(root, 'rule.json'); await writeFile(rules, jsonBytes(rule));
  await assert.rejects(() => build({ rules, out: join(root, 'missing-build'), channel: 'production' }), /evidence-root/);
  const evidence = join(root, 'evidence');
  await mkdir(join(evidence, 'reviews'), { recursive: true }); await mkdir(join(evidence, 'sources'));
  await writeFile(join(evidence, 'reviews', 'authorization.txt'), 'Synthetic test fixture, not real authorization.');
  await writeFile(join(evidence, 'reviews', 'report.txt'), 'Synthetic test fixture, no OS execution.');
  await writeFile(join(evidence, 'sources', sha256(source)), 'wrong source');
  await assert.rejects(() => build({ rules, out: join(root, 'bad-source-build'), channel: 'production', evidenceRoot: evidence }), /hash mismatch/);
  await writeFile(join(evidence, 'sources', sha256(source)), source);
  const built = await build({ rules, out: join(root, 'build'), channel: 'production', evidenceRoot: evidence });
  assert.equal(built.metadata.exampleOnly, false);
  assert.equal(built.metadata.fixtureStatus, 'not_executed_by_compiler');
  await loadAndVerifyBuild(join(root, 'build'), 'production');
  rule.authorization.evidenceRef = '../escape'; await writeFile(rules, jsonBytes(rule));
  await assert.rejects(() => build({ rules, out: join(root, 'traversal-build'), channel: 'production', evidenceRoot: evidence }), /traversal/);
});
