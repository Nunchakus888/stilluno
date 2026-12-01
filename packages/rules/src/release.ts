import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, KeyObject, randomUUID } from 'node:crypto';
import { mkdir, rename, rmdir, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { assert, ENGINE_PROFILE, MAX_ARTIFACT_BYTES, MAX_MANIFEST_BYTES } from './types.ts';
import type { Channel, ReleaseManifest } from './types.ts';
import { strictJSON, jsonBytes, object, exactKeys } from './json.ts';
import { assertManifestSchema } from './schema.ts';
import { readInside, readBounded, writeNew, makeNewDirectory, sha256 } from './files.ts';
import { loadAndVerifyBuild } from './build.ts';
import { parseBloomPlist } from './bloom.ts';
import { isReservedHost } from './hosts.ts';

const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function publicKeyFromBytes(bytes: Buffer): KeyObject {
  const key = bytes.length === 32
    ? createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, bytes]), format: 'der', type: 'spki' })
    : createPublicKey(bytes);
  assert(key.asymmetricKeyType === 'ed25519', 'Only Ed25519 public keys are trusted');
  return key;
}

export function rawPublicKey(key: KeyObject): Buffer {
  const publicKey = key.type === 'private' ? createPublicKey(key) : key;
  assert(publicKey.asymmetricKeyType === 'ed25519', 'Expected Ed25519 key');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  assert(der.length === SPKI_ED25519_PREFIX.length + 32 && der.subarray(0, SPKI_ED25519_PREFIX.length).equals(SPKI_ED25519_PREFIX), 'Unexpected Ed25519 SPKI encoding');
  return der.subarray(SPKI_ED25519_PREFIX.length);
}

export async function keygen(out: string): Promise<{ publicKeyBase64: string }> {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = rawPublicKey(publicKey);
  await makeNewDirectory(out);
  await writeNew(out, 'private-key.pem', Buffer.from(privateKey.export({ format: 'pem', type: 'pkcs8' })), 0o600);
  await writeNew(out, 'public-key.pem', Buffer.from(publicKey.export({ format: 'pem', type: 'spki' })));
  await writeNew(out, 'public-key.raw', raw);
  await writeNew(out, 'public-key.base64', Buffer.from(`${raw.toString('base64')}\n`));
  return { publicKeyBase64: raw.toString('base64') };
}

export function assertOrigin(origin: string, channel: Channel = 'development'): void {
  assert(origin.length <= 253 && /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(origin), `Expected a fixed HTTPS DNS origin without credentials, port, path, query or fragment: ${origin}`);
  const url = new URL(origin);
  assert(url.origin === origin && url.pathname === '/', 'Non-canonical origin');
  assert(channel === 'development' || !isReservedHost(url.hostname), `${channel} rejects reserved/example/local service hosts`);
}

export interface VerifyPolicy {
  channel: Channel;
  artifactOrigin: string;
  pirOrigin: string;
  issuerOrigin: string;
  clientBuild: number;
  minimumSequence: number;
  trustedKeys: ReadonlyMap<string, KeyObject>;
  now?: Date;
}

export function verifyManifest(payload: Buffer, signature: Buffer, policy: VerifyPolicy): ReleaseManifest {
  assert(signature.length === 64, 'Ed25519 signature must be exactly 64 raw bytes');
  const parsed = strictJSON(payload, MAX_MANIFEST_BYTES);
  const record = object(parsed, 'Manifest');
  assert(typeof record.signingKeyId === 'string', 'Manifest is missing signingKeyId');
  const key = policy.trustedKeys.get(record.signingKeyId);
  assert(key && key.asymmetricKeyType === 'ed25519', 'Untrusted signing key ID');
  assert(verify(null, payload, key, signature), 'Manifest signature verification failed');
  assertManifestSchema(parsed);
  assert(parsed.channel === policy.channel, 'Unexpected release channel');
  assert(Number.isSafeInteger(policy.minimumSequence) && policy.minimumSequence >= 0 && parsed.sequence > policy.minimumSequence, 'Release sequence must exceed the trusted channel sequence');
  assert(Number.isSafeInteger(policy.clientBuild) && policy.clientBuild >= parsed.minClientBuild, 'Client build is incompatible');
  assertOrigin(policy.artifactOrigin, policy.channel); assertOrigin(policy.pirOrigin, policy.channel); assertOrigin(policy.issuerOrigin, policy.channel);
  assert(parsed.pir.serverOrigin === policy.pirOrigin && parsed.pir.issuerOrigin === policy.issuerOrigin, 'PIR or issuer host differs from fixed trusted configuration');
  assert(parsed.engineProfile === ENGINE_PROFILE, 'Unsupported engine profile');
  // An exact URL comparison closes traversal, alternate spelling, host and cross-release paths.
  for (const [kind, basename] of [['bloom', 'bloom.plist'], ['catalog', 'catalog.json']] as const) {
    assert(parsed.artifacts[kind].url === `${policy.artifactOrigin}/releases/${parsed.releaseId}/${basename}`, `Untrusted ${kind} artifact origin or path`);
  }
  const now = policy.now?.getTime() ?? Date.now();
  assert(Number.isFinite(now) && Date.parse(parsed.issuedAt) <= now + 300_000, 'Release issuance is too far in the future');
  return parsed;
}

export function verifyArtifact(bytes: Buffer, expected: { bytes: number; sha256: string }): void {
  assert(bytes.length > 0 && bytes.length <= MAX_ARTIFACT_BYTES && bytes.length === expected.bytes, 'Artifact byte count mismatch');
  assert(sha256(bytes) === expected.sha256, 'Artifact SHA-256 mismatch');
}

export function verifyCatalog(bytes: Buffer, releaseId: string): void {
  const catalog = object(strictJSON(bytes, MAX_ARTIFACT_BYTES), 'Catalog');
  exactKeys(catalog, ['schemaVersion', 'releaseId', 'entries'], 'Catalog');
  assert(catalog.schemaVersion === 1 && catalog.releaseId === releaseId && Array.isArray(catalog.entries), 'Catalog release mismatch or invalid entries');
  // This compiler has no reviewed app-catalog ingestion yet. Empty is truthful.
  assert(catalog.entries.length === 0, 'Catalog entries require a future reviewed catalog ingestion workflow');
}

export async function verifyRelease(root: string, policy: VerifyPolicy): Promise<ReleaseManifest> {
  const payload = await readInside(root, 'manifest.payload.json', MAX_MANIFEST_BYTES);
  const signature = await readInside(root, 'manifest.sig', 64);
  const manifest = verifyManifest(payload, signature, policy);
  const bloom = await readInside(root, 'bloom.plist', MAX_ARTIFACT_BYTES);
  const catalog = await readInside(root, 'catalog.json', MAX_ARTIFACT_BYTES);
  verifyArtifact(bloom, manifest.artifacts.bloom);
  verifyArtifact(catalog, manifest.artifacts.catalog);
  parseBloomPlist(bloom);
  verifyCatalog(catalog, manifest.releaseId);
  return manifest;
}

export interface ReleaseOptions {
  build: string; out: string; channel: Channel; releaseId: string; sequence: number;
  artifactOrigin: string; pirOrigin: string; issuerOrigin: string; signingKeyId: string;
  privateKey: string; compilerRevision: string; pirDeploymentRef: string; minClientBuild: number;
  issuedAt?: string;
}

export async function release(options: ReleaseOptions): Promise<{ manifest: ReleaseManifest; releaseDirectory: string }> {
  const built = await loadAndVerifyBuild(options.build, options.channel);
  const bloom = built.files.get('bloom.plist')!;
  const catalog = jsonBytes({ schemaVersion: 1, releaseId: options.releaseId, entries: [] });
  const manifest: ReleaseManifest = {
    schemaVersion: 1, exampleOnly: built.metadata.exampleOnly, channel: options.channel,
    sequence: options.sequence, releaseId: options.releaseId, engineProfile: ENGINE_PROFILE,
    datasetHash: built.metadata.datasetHash, minClientBuild: options.minClientBuild,
    pirDeploymentRef: options.pirDeploymentRef,
    pir: { serverOrigin: options.pirOrigin, issuerOrigin: options.issuerOrigin },
    artifacts: {
      bloom: { url: `${options.artifactOrigin}/releases/${options.releaseId}/bloom.plist`, sha256: sha256(bloom), bytes: bloom.length },
      catalog: { url: `${options.artifactOrigin}/releases/${options.releaseId}/catalog.json`, sha256: sha256(catalog), bytes: catalog.length },
    },
    issuedAt: options.issuedAt ?? new Date().toISOString(), signingKeyId: options.signingKeyId,
    compilerRevision: options.compilerRevision, sourceSnapshotHash: built.metadata.sourceSnapshotHash,
  };
  assertManifestSchema(manifest);
  const privateKey = createPrivateKey(await readBounded(options.privateKey, 16_384));
  assert(privateKey.asymmetricKeyType === 'ed25519', 'Signing requires an Ed25519 private key');
  const payload = jsonBytes(manifest);
  const signature = sign(null, payload, privateKey);
  verifyManifest(payload, signature, {
    channel: options.channel, artifactOrigin: options.artifactOrigin, pirOrigin: options.pirOrigin,
    issuerOrigin: options.issuerOrigin, clientBuild: options.minClientBuild, minimumSequence: 0,
    trustedKeys: new Map([[options.signingKeyId, createPublicKey(privateKey)]]),
  });
  const root = resolve(options.out);
  await mkdir(root, { recursive: true });
  // Serialize local publishers so two concurrent releases cannot lower a channel pointer.
  const lock = resolve(root, '.publish-lock');
  await mkdir(lock);
  try {
    const pointerPath = `channels/${options.channel}.json`;
    try {
      const existing = object(strictJSON(await readInside(root, pointerPath, MAX_MANIFEST_BYTES)), 'Existing pointer');
      assert(Number.isSafeInteger(existing.sequence) && options.sequence > Number(existing.sequence), 'Channel pointer sequence must increase');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const releaseDirectory = resolve(root, 'releases', options.releaseId);
    await makeNewDirectory(releaseDirectory);
    await writeNew(releaseDirectory, 'bloom.plist', bloom);
    await writeNew(releaseDirectory, 'catalog.json', catalog);
    await writeNew(releaseDirectory, 'manifest.payload.json', payload);
    await writeNew(releaseDirectory, 'manifest.sig', signature);
    const pointer = jsonBytes({
      schemaVersion: 1, channel: options.channel, releaseId: options.releaseId, sequence: options.sequence,
      manifestUrl: `${options.artifactOrigin}/releases/${options.releaseId}/manifest.payload.json`,
      signatureUrl: `${options.artifactOrigin}/releases/${options.releaseId}/manifest.sig`,
    });
    const temporary = `channels/.${options.channel}.${randomUUID()}.tmp`;
    try {
      await writeNew(root, temporary, pointer);
      await rename(resolve(root, temporary), resolve(root, pointerPath));
    } finally {
      await unlink(resolve(root, temporary)).catch(() => {});
    }
    return { manifest, releaseDirectory };
  } finally { await rmdir(lock); }
}
