#!/usr/bin/env node
import { mkdir, readFile, writeFile, access, mkdtemp, stat, readdir, rename } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import { parseEnv } from 'node:util';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { loadAndVerifyBuild } from '../../packages/rules/src/build.ts';

const root = dirname(fileURLToPath(import.meta.url));
const work = join(root, '.work');
const upstream = JSON.parse(await readFile(join(root, 'upstream-lock.json'), 'utf8'));
const source = which => join(work, 'upstream', upstream[which].directory);
const binary = which => join(source(which), '.build', 'release', upstream[which].product);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function ensure(condition, message) { if (!condition) throw new Error(message); }
async function exists(path) { try { await access(path); return true; } catch { return false; } }

async function execute(command, args, cwd, capture = false) {
  const child = spawn(command, args, { cwd, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    env: { ...process.env, SWIFT_HOMOMORPHIC_ENCRYPTION_ENABLE_BENCHMARKING: '0' } });
  const output = [];
  if (capture) child.stdout.on('data', x => output.push(x));
  const [code] = await once(child, 'exit');
  ensure(code === 0, `${command} failed; inspect the preceding command output`);
  return Buffer.concat(output).toString('utf8').trim();
}

export function validateEnvironment(values) {
  const bundleId = values.PIR_BUNDLE_ID;
  ensure(typeof bundleId === 'string' && /^[a-zA-Z][a-zA-Z0-9-]*(?:\.[a-zA-Z][a-zA-Z0-9-]*){2,}$/.test(bundleId), 'Set PIR_BUNDLE_ID to the main app bundle ID');
  const token = values.PIR_DEVELOPMENT_TOKEN;
  ensure(typeof token === 'string' && /^[a-zA-Z0-9_-]{43,128}$/.test(token), 'PIR_DEVELOPMENT_TOKEN must be a local random 32-byte token');
  const host = values.PIR_HOST ?? '127.0.0.1';
  ensure(['127.0.0.1', '::1', '0.0.0.0'].includes(host), 'PIR_HOST must be a supported explicit bind address');
  ensure(host !== '0.0.0.0' || values.PIR_ALLOW_NETWORK === '1', 'LAN binding requires PIR_ALLOW_NETWORK=1');
  const port = Number(values.PIR_PORT ?? '8080');
  ensure(Number.isInteger(port) && port >= 1024 && port <= 65535, 'Invalid PIR_PORT');
  return { bundleId, token, host, port };
}

async function environment() {
  ensure(await exists(join(root, '.env')), 'Run node infra/pir/cli.mjs init, then review infra/pir/.env');
  return validateEnvironment(parseEnv(await readFile(join(root, '.env'), 'utf8')));
}

async function init() {
  await mkdir(work, { recursive: true, mode: 0o700 });
  const path = join(root, '.env');
  ensure(!await exists(path), '.env already exists; keeping existing credentials unchanged');
  await writeFile(path, `PIR_BUNDLE_ID=com.stilluno.app\nPIR_HOST=127.0.0.1\nPIR_PORT=8080\nPIR_DEVELOPMENT_TOKEN=${randomBytes(32).toString('base64url')}\n`, { flag: 'wx', mode: 0o600 });
  console.info('Created infra/pir/.env with a unique local development token. Review bundle ID before device testing.');
}

async function verifyCheckout(which) {
  const path = source(which);
  ensure(await exists(join(path, '.git')), 'Run fetch first');
  ensure(await execute('git', ['rev-parse', 'HEAD'], path, true) === upstream[which].revision, `${which} revision differs from upstream-lock.json`);
  ensure(await execute('git', ['status', '--porcelain', '--untracked-files=no'], path, true) === '', `${which} tracked sources changed; do not build unreviewed changes`);
  ensure(await exists(join(path, 'Package.resolved')), 'Pinned upstream Package.resolved is required');
}

async function fetchSources() {
  await mkdir(join(work, 'upstream'), { recursive: true, mode: 0o700 });
  for (const which of ['service', 'processor']) {
    const entry = upstream[which], path = source(which);
    if (!await exists(path)) {
      await execute('git', ['clone', '--no-checkout', '--filter=blob:none', entry.url, path], root);
      await execute('git', ['checkout', '--detach', entry.revision], path);
    }
    await verifyCheckout(which);
  }
  const pins = JSON.parse(await readFile(join(source('service'), 'Package.resolved'), 'utf8')).pins;
  ensure(pins.find(x => x.identity === 'swift-homomorphic-encryption')?.state.revision === upstream.processor.revision,
    'Processor must match the HE revision pinned by the service');
  console.info('Fetched and checked both fixed upstream commits and committed dependency locks.');
}

async function build() {
  for (const which of ['service', 'processor']) {
    await verifyCheckout(which);
    await execute('swift', ['build', '-c', 'release', '--force-resolved-versions', '--product', upstream[which].product], source(which));
    await verifyCheckout(which);
    await access(binary(which), constants.X_OK);
  }
  console.info('Release binaries built. No PIR server has been started.');
}

/** Writes the actual Apple configuration without altering the compiler's same-source PIR dataset. */
export async function configure(buildDirectory, outputRoot = work, envValues) {
  const env = envValues ? validateEnvironment(envValues) : await environment();
  ensure(buildDirectory, 'Pass the rule compiler build directory');
  const built = await loadAndVerifyBuild(resolve(buildDirectory), 'development');
  ensure(built.metadata.keyCount > 0 && built.metadata.keyCount <= 50_000, 'This local scaffold supports exactly one shard (1..50,000 keys)');
  await mkdir(outputRoot, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(outputRoot, 'run-'));
  const input = built.files.get('pir-input.txtpb');
  const data = JSON.parse(built.files.get('dataset.json').toString('utf8'));
  await writeFile(join(directory, 'input.txtpb'), input, { mode: 0o600 });
  await writeFile(join(directory, 'url-config.json'), JSON.stringify({
    inputDatabase: 'input.txtpb', outputDatabase: 'url-SHARD_ID.bin', outputPirParameters: 'url-SHARD_ID.params.txtpb',
    rlweParameters: 'n_4096_logq_27_28_28_logt_5', sharding: { entryCountPerShard: 50_000 }, trialsPerShard: 5, databaseType: 'keyword',
  }, null, 2) + '\n', { mode: 0o600 });
  await writeFile(join(directory, 'service-config.json'), JSON.stringify({
    tokens: [env.token], usecases: [{ fileStem: 'url', shardCount: 1, name: `${env.bundleId}.url.filtering`, versionCount: 2 }],
  }, null, 2) + '\n', { mode: 0o600 });
  const state = { schemaVersion: 1, developmentOnly: true, directory, datasetHash: built.metadata.datasetHash,
    pirInputSha256: digest(input), usecase: `${env.bundleId}.url.filtering`, containsAppleOnboardingKey: data.keys.includes('www.apple.com/url-filter-test'),
    serviceRevision: upstream.service.revision, processorRevision: upstream.processor.revision, processed: false };
  await writeFile(join(directory, 'provenance.json'), JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  await writeFile(join(outputRoot, 'current.json.tmp'), JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  await rename(join(outputRoot, 'current.json.tmp'), join(outputRoot, 'current.json'));
  return state;
}

async function current() {
  const state = JSON.parse(await readFile(join(work, 'current.json'), 'utf8'));
  ensure(state.developmentOnly === true && state.serviceRevision === upstream.service.revision
    && state.processorRevision === upstream.processor.revision, 'Unexpected PIR state');
  ensure(resolve(state.directory).startsWith(work + '/'), 'PIR state directory is outside its local workspace');
  ensure(digest(await readFile(join(state.directory, 'input.txtpb'))) === state.pirInputSha256, 'PIR input changed after configuration');
  return state;
}

async function processDataset() {
  const state = await current();
  await verifyCheckout('processor');
  await access(binary('processor'), constants.X_OK);
  await execute(binary('processor'), ['url-config.json'], state.directory);
  for (const name of ['url-0.bin', 'url-0.params.txtpb']) ensure((await stat(join(state.directory, name))).size > 0, `Missing processed output: ${name}`);
  const extra = (await readdir(state.directory)).filter(x => /^url-[1-9]\d*\.(?:bin|params\.txtpb)$/.test(x));
  ensure(extra.length === 0, 'Dataset produced more than one shard; update configuration explicitly');
  state.processed = true;
  state.outputs = {};
  for (const name of ['url-0.bin', 'url-0.params.txtpb']) state.outputs[name] = digest(await readFile(join(state.directory, name)));
  await writeFile(join(work, 'current.json.tmp'), JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  await rename(join(work, 'current.json.tmp'), join(work, 'current.json'));
  console.info(JSON.stringify({ processed: true, datasetHash: state.datasetHash, containsAppleOnboardingKey: state.containsAppleOnboardingKey }));
}

async function runServer() {
  const env = await environment(), state = await current();
  ensure(state.processed === true, 'Run prepare/process before starting the server');
  await verifyCheckout('service');
  for (const [name, sha] of Object.entries(state.outputs)) ensure(digest(await readFile(join(state.directory, name))) === sha, 'Processed PIR database changed');
  const config = JSON.parse(await readFile(join(state.directory, 'service-config.json'), 'utf8'));
  ensure(config.tokens.length === 1 && config.tokens[0] === env.token, 'Token changed: rerun configure/prepare');
  ensure(config.usecases[0].name === `${env.bundleId}.url.filtering`, 'Bundle ID changed: rerun configure/prepare');
  await access(binary('service'), constants.X_OK);
  const child = spawn(binary('service'), ['--hostname', env.host, '--port', String(env.port), 'service-config.json'], { cwd: state.directory, stdio: 'inherit' });
  return { child, env };
}

async function smoke(start) {
  const started = start ? await runServer() : undefined;
  const env = started?.env ?? await environment();
  const origin = `http://${env.host === '::1' ? '[::1]' : '127.0.0.1'}:${env.port}`;
  const get = (path, options = {}) => fetch(origin + path, { ...options, signal: AbortSignal.timeout(2000) });
  try {
    let ready = false;
    for (let retry = 0; retry < 40; retry++) {
      try { const response = await get('/config'); if (response.ok) { await response.arrayBuffer(); ready = true; break; } } catch {}
      if (started?.child.exitCode !== null && started?.child.exitCode !== undefined) throw new Error('PIR service exited during startup');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    ensure(ready, 'PIR service did not become ready on /config');
    const directory = await get('/.well-known/private-token-issuer-directory');
    ensure(directory.status === 200, 'Issuer directory unavailable');
    const bytes = new Uint8Array(await directory.arrayBuffer());
    ensure(bytes.length <= 16_384, 'Issuer directory exceeds Apple limit');
    const doc = JSON.parse(new TextDecoder().decode(bytes));
    ensure(doc['issuer-request-uri'] === '/issue' && doc['token-keys']?.length > 0, 'Unexpected real issuer directory protocol');
    ensure((await get('/token-key-for-user-token')).status === 401, 'Issuer allowed an unauthenticated user');
    const key = await get('/token-key-for-user-token', { headers: { Authorization: `Bearer ${env.token}` } });
    ensure(key.status === 200 && (await key.arrayBuffer()).byteLength > 128, 'Authenticated issuer public key unavailable');
    const query = await get('/queries', { method: 'POST', body: new Uint8Array() });
    ensure(query.status === 401, 'PIR queries did not require a Privacy Pass token');
    console.info('PIR smoke passed: real protobuf config, issuer directory/key, unauthorized issuer and query rejection. This does not prove an encrypted query or an iPhone filtering result.');
  } finally {
    if (started && started.child.exitCode === null) { started.child.kill('SIGTERM'); await once(started.child, 'exit'); }
  }
}

async function main() {
  process.umask(0o077);
  const [command, argument] = process.argv.slice(2);
  if (command === 'init') await init();
  else if (command === 'fetch') await fetchSources();
  else if (command === 'build') await build();
  else if (command === 'configure') { const state = await configure(argument); console.info(JSON.stringify({ configured: true, processed: false, datasetHash: state.datasetHash })); }
  else if (command === 'process') await processDataset();
  else if (command === 'prepare') { await configure(argument); await processDataset(); }
  else if (command === 'run') {
    const { child } = await runServer();
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
    const [code] = await once(child, 'exit'); process.exitCode = code ?? 1;
  } else if (command === 'smoke') await smoke(argument === '--start');
  else throw new Error('Usage: node infra/pir/cli.mjs init|fetch|build|configure <rules-build>|process|prepare <rules-build>|run|smoke [--start]');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
