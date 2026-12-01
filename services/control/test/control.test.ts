import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { X509Certificate, randomBytes } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import { loadConfig } from '../src/config.ts';
import { createControlServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { createAppleVerifier, normalizeTransaction } from '../src/apple.ts';
import type { AppleVerifier, Transaction } from '../src/apple.ts';
import type { Config } from '../src/config.ts';

const bootstrap = randomBytes(32).toString('base64url');
const issuerSecret = randomBytes(32).toString('base64url');
const at = 1_800_000_000_000;
const grant: Transaction = { id: '123456', originalId: '123450', productId: 'com.stilluno.yearly', expiresAt: at + 86400_000, signedAt: at, revokedAt: null, upgraded: false };

async function fixture(t: TestContext, apple?: AppleVerifier, mode: 'development' | 'production' = 'development') {
  const dir = await mkdtemp(join(tmpdir(), 'stilluno-control-'));
  const config = loadConfig({ STILLUNO_MODE: mode, STILLUNO_ARTIFACT_ROOT: join(dir, 'public'), STILLUNO_ISSUER_SECRET: issuerSecret,
    ...(mode === 'development' ? { STILLUNO_DEVELOPMENT_TOKEN: bootstrap } : {}) }, dir);
  const store = new Store(':memory:');
  const server = createControlServer(config, { store, apple, clock: () => at });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); store.close(); await rm(dir, { recursive: true, force: true }); });
  async function send(path: string, options: { method?: string; body?: unknown; bearer?: string; host?: string; headers?: Record<string, string> } = {}) {
    const data = options.body === undefined ? '' : JSON.stringify(options.body);
    return await new Promise<{ status: number; bytes: Buffer; json: any; headers: Record<string, unknown> }>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port, path, method: options.method ?? 'GET', headers: {
        Host: options.host ?? `127.0.0.1:${port}`,
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(data)) }),
        ...(options.bearer ? { Authorization: `Bearer ${options.bearer}` } : {}), ...options.headers,
      } }, response => {
        const parts: Buffer[] = [];
        response.on('data', x => parts.push(Buffer.from(x)));
        response.on('end', () => {
          const bytes = Buffer.concat(parts);
          let json: unknown;
          try { json = JSON.parse(bytes.toString('utf8')); } catch { json = undefined; }
          resolve({ status: response.statusCode!, bytes, json, headers: response.headers });
        });
      });
      r.on('error', reject); r.end(data);
    });
  }
  return { dir, config, store, send };
}

test('configuration fails closed for unverified environments and production development credentials', () => {
  for (const environment of ['Xcode', 'LocalTesting', 'sandbox']) assert.throws(() => loadConfig({ APPLE_ENVIRONMENT: environment }));
  assert.throws(() => loadConfig({ STILLUNO_MODE: 'production', STILLUNO_DEVELOPMENT_TOKEN: bootstrap }));
  assert.throws(() => loadConfig({ STILLUNO_MODE: 'production', APPLE_ENVIRONMENT: 'Sandbox' }));
  assert.throws(() => loadConfig({ STILLUNO_HOST: '0.0.0.0' }));
  assert.throws(() => loadConfig({ STILLUNO_HOST: '0.0.0.0', STILLUNO_ALLOW_NETWORK: '1' }));
  assert.throws(() => loadConfig({ STILLUNO_DEVELOPMENT_TOKEN: 'shared-secret' }));
});

test('unconfigured purchases and notifications reject instead of inventing paid access', async t => {
  const { send } = await fixture(t);
  assert.equal((await send('/health')).json.purchases, 'disabled');
  for (const path of ['/v1/entitlements/exchange', '/v1/app-store/notifications']) {
    assert.equal((await send(path, { method: 'POST', body: { paid: true } })).status, 503);
  }
  assert.equal((await send('/queries', { method: 'POST', body: { url: 'https://sensitive.example' } })).status, 404);
});

test('production has no development authorization route', async t => {
  const { send } = await fixture(t, undefined, 'production');
  assert.equal((await send('/v1/development/authorize', { method: 'POST', bearer: bootstrap, body: {} })).status, 404);
});

test('development credentials, issuer boundary and feedback require authorization', async t => {
  const { send, store } = await fixture(t);
  const route = '/v1/development/authorize';
  assert.equal((await send(route, { method: 'POST', body: {} })).status, 401);
  const issued = await send(route, { method: 'POST', body: {}, bearer: bootstrap });
  assert.equal(issued.status, 201);
  assert.equal(issued.json.developmentOnly, true);
  const userToken = issued.json.userToken;
  assert.equal(store.db.prepare('SELECT hash FROM tokens').get()?.hash === userToken, false);
  assert.equal((await send('/v1/entitlements/refresh', { method: 'POST', body: {} })).status, 401);
  assert.equal((await send('/v1/entitlements/refresh', { method: 'POST', body: {}, bearer: userToken })).json.source, 'development');
  assert.equal((await send('/internal/issuer/authorize', { method: 'POST', body: { userToken }, bearer: userToken })).status, 401);
  const authorized = await send('/internal/issuer/authorize', { method: 'POST', body: { userToken }, bearer: issuerSecret });
  assert.equal(authorized.status, 200);
  assert.deepEqual(Object.keys(authorized.json).sort(), ['authorized', 'expiresAt']);
  const body = { reason: 'ads_visible', appBuild: '1', osVersion: '26.1', releaseId: 'dev-001', filterEnabled: true };
  assert.equal((await send('/v1/feedback', { method: 'POST', body })).status, 401);
  assert.equal((await send('/v1/feedback', { method: 'POST', body, bearer: userToken })).status, 202);
  for (const field of ['url', 'cookie', 'authorization', 'deviceId', 'email', 'screenshot', 'notes', 'nested']) {
    assert.equal((await send('/v1/feedback', { method: 'POST', body: { ...body, [field]: 'sensitive' }, bearer: userToken })).status, 400, field);
  }
  assert.equal((await send('/v1/feedback', { method: 'POST', body: { ...body, osVersion: 'https://private.example' }, bearer: userToken })).status, 400);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM feedback').get()?.count, 1);
});

test('only approved artifact names are served; traversal, hostile Host and symlinks are rejected', async t => {
  const { send, dir, config } = await fixture(t);
  await mkdir(join(config.artifacts, 'releases', 'dev-1'), { recursive: true });
  const manifest = Buffer.from('{"signed":"exact bytes"}\n');
  await writeFile(join(config.artifacts, 'releases', 'dev-1', 'manifest.payload.json'), manifest);
  await writeFile(join(dir, 'secret'), 'private-key-material');
  await symlink(join(dir, 'secret'), join(config.artifacts, 'releases', 'dev-1', 'manifest.sig'));
  const response = await send('/releases/dev-1/manifest.payload.json');
  assert.equal(response.status, 200); assert.deepEqual(response.bytes, manifest);
  assert.equal((await send('/releases/dev-1/manifest.payload.json', { method: 'HEAD' })).bytes.length, 0);
  assert.equal((await send('/releases/dev-1/manifest.payload.json', { headers: { 'If-None-Match': String(response.headers.etag) } })).status, 304);
  for (const path of ['/../secret', '/releases/%2e%2e/secret', '/releases/dev-1/%2e%2e/secret', '/releases/dev-1/manifest.sig', '/.env', '/releases/dev-1/signing.key', '/releases/dev-1/manifest.payload.json?url=secret']) {
    const result = await send(path);
    assert(result.status >= 400, path); assert.equal(result.bytes.includes('private-key-material'), false);
  }
  assert.equal((await send('/health', { host: 'attacker.example' })).status, 421);
});

test('notification replay and old grants cannot undo a refund; a separate valid renewal can grant', () => {
  const store = new Store(':memory:');
  try {
    store.observe(grant);
    const issued = store.issue(grant.originalId, 'apple', grant.expiresAt, at);
    assert(store.access(issued.token, at + 1, false));
    const revoked = { ...grant, revokedAt: at + 20, signedAt: at + 20 };
    const notification = { id: 'notification-1', signedAt: at + 20, transaction: revoked };
    assert.equal(store.recordNotification(notification), true);
    assert.equal(store.recordNotification(notification), false);
    store.observe(grant);
    store.observe({ ...grant, signedAt: at + 30 });
    assert.equal(store.access(issued.token, at + 40, false), undefined);
    store.observe({ ...grant, id: '123457', signedAt: at + 40, expiresAt: at + 172800_000 });
    assert.equal(store.entitlement(grant.originalId, at + 50), at + 172800_000);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM notifications').get()?.count, 1);
  } finally { store.close(); }
});

test('exchange and notification business flow checks signed boundary then immediately revokes access', async t => {
  const apple: AppleVerifier = {
    purchasesReady: true, notificationsReady: true,
    exchange: async () => grant,
    notification: async () => ({ id: 'notification-1', signedAt: at + 1, transaction: { ...grant, revokedAt: at + 1, signedAt: at + 1 } }),
  };
  const { send } = await fixture(t, apple);
  assert.equal((await send('/v1/entitlements/exchange', { method: 'POST', body: { paid: true } })).status, 400);
  const issued = await send('/v1/entitlements/exchange', { method: 'POST', body: { signedTransactionInfo: 'a.b.c' } });
  assert.equal(issued.status, 200);
  const userToken = issued.json.userToken;
  assert.equal((await send('/v1/entitlements/refresh', { method: 'POST', body: {}, bearer: userToken })).status, 200);
  const notify = () => send('/v1/app-store/notifications', { method: 'POST', body: { signedPayload: 'a.b.c' } });
  assert.equal((await notify()).json.duplicate, false);
  assert.equal((await notify()).json.duplicate, true);
  assert.equal((await send('/v1/entitlements/refresh', { method: 'POST', body: {}, bearer: userToken })).status, 401);
  assert.equal((await send('/v1/entitlements/exchange', { method: 'POST', body: { signedTransactionInfo: 'a.b.c' } })).status, 403);
});

test('official Apple verifier rejects a fabricated JWS before any API grant', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stilluno-apple-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'root.der'), new X509Certificate(rootCertificates[0]).raw);
  await writeFile(join(dir, 'api.p8'), 'invalid-test-key');
  const config = loadConfig({ APPLE_ENVIRONMENT: 'Sandbox', APPLE_BUNDLE_ID: 'com.stilluno.app', APPLE_PRODUCT_IDS: grant.productId,
    APPLE_ROOT_CA_FILES: 'root.der', APPLE_API_KEY_FILE: 'api.p8', APPLE_API_KEY_ID: 'TEST', APPLE_API_ISSUER_ID: 'test' }, dir);
  const apple = createAppleVerifier(config);
  assert(apple.purchasesReady);
  const encode = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const forged = `${encode({ alg: 'none' })}.${encode({ bundleId: 'com.stilluno.app', environment: 'Sandbox', transactionId: grant.id,
    originalTransactionId: grant.originalId, productId: grant.productId, type: 'Auto-Renewable Subscription', signedDate: Date.now(), expiresDate: Date.now() + 86400_000 })}.Zm9yZ2Vk`;
  await assert.rejects(apple.exchange(forged), { code: 'invalid_apple_signature' });
  await assert.rejects(apple.notification(forged), { code: 'invalid_apple_signature' });
});

test('transaction allowlist rejects wrong product, app, environment, type and future signed dates', () => {
  const config: Config['apple'] = { environment: 'Sandbox', bundleId: 'com.stilluno.app', products: new Set([grant.productId]), rootCAFiles: [] };
  const payload = { transactionId: grant.id, originalTransactionId: grant.originalId, productId: grant.productId,
    bundleId: 'com.stilluno.app', environment: 'Sandbox', type: 'Auto-Renewable Subscription', expiresDate: grant.expiresAt, signedDate: at };
  assert.equal(normalizeTransaction(payload, config, at).originalId, grant.originalId);
  for (const change of [{ productId: 'other' }, { bundleId: 'other' }, { environment: 'Production' }, { type: 'Consumable' }, { signedDate: at + 120_000 }, { expiresDate: undefined }]) {
    assert.throws(() => normalizeTransaction({ ...payload, ...change }, config, at));
  }
});

test('SQLite restart preserves revocation and idempotency without storing bearer plaintext', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stilluno-persist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'db.sqlite');
  let store = new Store(path);
  store.observe(grant);
  const issued = store.issue(grant.originalId, 'apple', grant.expiresAt, at);
  const notification = { id: 'persisted', signedAt: at + 1, transaction: { ...grant, revokedAt: at + 1, signedAt: at + 1 } };
  store.recordNotification(notification); store.close();
  store = new Store(path);
  assert.equal(store.recordNotification(notification), false);
  assert.equal(store.access(issued.token, at + 2, false), undefined);
  store.close();
  assert.equal((await readFile(path)).includes(issued.token), false);
  assert.throws(() => new Store(path, 'production:Production'), /another mode/);
});
