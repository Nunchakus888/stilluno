#!/usr/bin/env node
/** Exercises real development artifacts across the CLI and HTTP service. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, rename, appendFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { once } from 'node:events';
import { request } from 'node:http';
import { loadConfig } from '../services/control/src/config.ts';
import { createControlServer } from '../services/control/src/server.ts';

const root = resolve(import.meta.dirname, '..');
const demoRoot = join(root, '.work/demo');
await mkdir(demoRoot, { recursive: true });
const runDirectory = await mkdtemp(join(demoRoot, 'run-'));
const build = join(runDirectory, 'build');
const keys = join(runDirectory, 'keys');
const published = join(runDirectory, 'published');
const releaseID = 'demo-001';
const release = join(published, 'releases', releaseID);
const artifactOrigin = 'https://rules.example.invalid';
const pirOrigin = 'https://pir.example.invalid';
const issuerOrigin = 'https://issuer.example.invalid';
const keyID = 'local-development';
const revision = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, encoding: 'utf8' });
// Only a brand-new, uncommitted repository needs this explicitly developmental marker.
const compilerRevision = revision.status === 0 ? revision.stdout.trim() : '0'.repeat(40);

function cli(...args) {
  const result = spawnSync(process.execPath, ['packages/rules/src/cli.ts', ...args], {
    cwd: root, encoding: 'utf8', timeout: 30_000,
  });
  if (result.status !== 0) throw new Error(`Rule CLI ${args[0]} failed: ${result.stderr || result.error?.message}`);
  return JSON.parse(result.stdout);
}

const validated = cli('validate', '--rules', 'examples/demo-rule.json', '--channel', 'development');
cli('build', '--rules', 'examples/demo-rule.json', '--channel', 'development', '--out', build, '--seed', '0');
cli('keygen', '--out', keys);
cli('release', '--build', build, '--out', published, '--channel', 'development',
  '--release-id', releaseID, '--sequence', '1', '--artifact-origin', artifactOrigin,
  '--pir-origin', pirOrigin, '--issuer-origin', issuerOrigin,
  '--signing-key-id', keyID, '--private-key', join(keys, 'private-key.pem'),
  '--compiler-revision', compilerRevision, '--pir-deployment-ref', 'demo-local', '--min-client-build', '1');
const verification = cli('verify', '--release', release, '--public-key', join(keys, 'public-key.raw'),
  '--signing-key-id', keyID, '--channel', 'development', '--artifact-origin', artifactOrigin,
  '--pir-origin', pirOrigin, '--issuer-origin', issuerOrigin, '--client-build', '1', '--minimum-sequence', '0');

const config = loadConfig({
  STILLUNO_MODE: 'development',
  STILLUNO_ARTIFACT_ROOT: published,
  STILLUNO_DATABASE: join(runDirectory, 'control.sqlite'),
}, root);
const server = createControlServer(config);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert(address && typeof address === 'object');
const base = `http://127.0.0.1:${address.port}`;
const get = (path, init = {}) => fetch(base + path, { ...init, signal: AbortSignal.timeout(5_000) });
try {
  const health = await get('/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).purchases, 'disabled');
  const channel = await get('/channels/development.json');
  assert.equal(channel.status, 200);
  assert.equal((await channel.json()).releaseId, releaseID);
  const downloads = {};
  for (const name of ['manifest.payload.json', 'manifest.sig', 'bloom.plist', 'catalog.json']) {
    const path = `/releases/${releaseID}/${name}`;
    const response = await get(path);
    assert.equal(response.status, 200, `${name} HTTP status`);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(bytes, await readFile(join(release, name)), `${name} must preserve signed bytes`);
    downloads[name] = bytes;
    const cached = await get(path, { headers: { 'If-None-Match': response.headers.get('etag') } });
    assert.equal(cached.status, 304);
    const head = await get(path, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), bytes.length);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  }
  const rawPublicKey = await readFile(join(keys, 'public-key.raw'));
  assert.equal(rawPublicKey.length, 32);
  const publicKey = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), rawPublicKey]),
    format: 'der', type: 'spki',
  });
  assert(verify(null, downloads['manifest.payload.json'], publicKey, downloads['manifest.sig']));
  assert.equal(JSON.parse(downloads['manifest.payload.json']).exampleOnly, true);
  assert.equal((await get('/keys/private-key.pem')).status, 404);
  const foreignHostStatus = await new Promise((resolveStatus, reject) => {
    const req = request(base + '/health', { headers: { Host: 'unexpected.invalid' } }, response => {
      response.resume();
      response.once('end', () => resolveStatus(response.statusCode));
    });
    req.setTimeout(5_000, () => req.destroy(new Error('Host allowlist check timed out')));
    req.once('error', reject);
    req.end();
  });
  assert.equal(foreignHostStatus, 421);
  assert.equal((await get('/v1/development/authorize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })).status, 503);
} finally {
  server.closeAllConnections();
  await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
}

const summary = {
  developmentOnly: true,
  generatedAt: new Date().toISOString(),
  compilerRevision,
  runDirectory,
  buildDirectory: build,
  publicDirectory: published,
  releaseDirectory: release,
  publicKeyPath: join(keys, 'public-key.raw'),
  validation: validated,
  verification,
  httpArtifacts: 'passed',
  swiftInterop: 'run swift test with the exported fixture paths',
};
const temporary = join(demoRoot, 'latest.json.tmp');
await writeFile(temporary, JSON.stringify(summary, null, 2) + '\n');
await rename(temporary, join(demoRoot, 'latest.json'));
if (process.env.GITHUB_ENV) {
  await appendFile(process.env.GITHUB_ENV,
    `STILLUNO_TEST_RELEASE_DIR=${release}\nSTILLUNO_TEST_PUBLIC_KEY_PATH=${join(keys, 'public-key.raw')}\n`);
}
console.log(JSON.stringify(summary, null, 2));
