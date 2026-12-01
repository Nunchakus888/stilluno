import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { constants } from 'node:fs';
import { lstat, realpath, open } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { timingSafeEqual, createHash } from 'node:crypto';
import type { Config } from './config.ts';
import { createAppleVerifier } from './apple.ts';
import type { AppleVerifier } from './apple.ts';
import { Store } from './store.ts';
import type { Access } from './store.ts';
import { HTTPError } from './errors.ts';

const MAX_BODY = 64 * 1024;
const MAX_ARTIFACT = 1024 * 1024;
const jsonType = 'application/json; charset=utf-8';
const artifactPattern = /^\/(?:channels\/(?:development|beta|production)\.json|releases\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}\/(?:manifest\.payload\.json|manifest\.sig|bloom\.plist|catalog\.json))$/;

function reply(res: ServerResponse, status: number, data: object): void {
  res.writeHead(status, { 'Content-Type': jsonType, 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
function secretMatches(actual: string | undefined, expected: string | undefined): boolean {
  if (!actual || !expected) return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
function bearer(req: IncomingMessage): string | undefined {
  const match = /^Bearer ([a-zA-Z0-9_-]{43,128})$/.exec(req.headers.authorization ?? '');
  return match?.[1];
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function exactKeys(body: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(body).some(k => !keys.includes(k))) throw new HTTPError(400, 'unsupported_fields');
}
function jws(body: Record<string, unknown>, field: string): string {
  exactKeys(body, [field]);
  const value = body[field];
  if (typeof value !== 'string' || value.length > 60_000 || !/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(value)) {
    throw new HTTPError(400, 'invalid_signed_payload');
  }
  return value;
}
async function readJSON(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) throw new HTTPError(415, 'json_required');
  if (req.headers['content-encoding']) throw new HTTPError(415, 'compressed_body_not_supported');
  const size = Number(req.headers['content-length'] ?? '0');
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BODY) throw new HTTPError(413, 'body_too_large');
  const parts: Buffer[] = [];
  let bytes = 0;
  // destroyOnReturn=false allows a bounded error response when the payload is too large.
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    bytes += part.length;
    if (bytes > MAX_BODY) throw new HTTPError(413, 'body_too_large');
    parts.push(Buffer.from(part));
  }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new HTTPError(400, 'invalid_json'); }
  if (!object(parsed)) throw new HTTPError(400, 'object_required');
  return parsed;
}

function validateFeedback(body: Record<string, unknown>): object {
  exactKeys(body, ['reason', 'appBuild', 'osVersion', 'releaseId', 'filterEnabled']);
  if (!['false_positive', 'ads_visible', 'activation_failed', 'update_failed'].includes(String(body.reason))
      || typeof body.appBuild !== 'string' || !/^\d{1,8}$/.test(body.appBuild)
      || typeof body.osVersion !== 'string' || !/^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/.test(body.osVersion)
      || typeof body.releaseId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(body.releaseId)
      || typeof body.filterEnabled !== 'boolean') throw new HTTPError(400, 'invalid_feedback');
  return body;
}

async function artifact(req: IncomingMessage, res: ServerResponse, config: Config, path: string): Promise<void> {
  if (!artifactPattern.test(path)) throw new HTTPError(404, 'not_found');
  try {
    const root = await realpath(config.artifacts);
    const pieces = path.slice(1).split('/');
    let candidate = root;
    for (const piece of pieces) {
      candidate = join(candidate, piece);
      if ((await lstat(candidate)).isSymbolicLink()) throw new HTTPError(404, 'not_found');
    }
    const resolved = await realpath(candidate);
    if (!resolved.startsWith(root + sep)) throw new HTTPError(404, 'not_found');
    const file = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_ARTIFACT) throw new HTTPError(404, 'not_found');
      const data = await file.readFile();
      if (data.length > MAX_ARTIFACT) throw new HTTPError(404, 'not_found');
      const etag = '"' + createHash('sha256').update(data).digest('hex') + '"';
      res.setHeader('Cache-Control', path.startsWith('/channels/') ? 'no-cache' : 'public, max-age=31536000, immutable');
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return; }
      res.writeHead(200, {
        'Content-Type': path.endsWith('.json') ? jsonType : 'application/octet-stream',
        'Content-Length': data.length,
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    } finally { await file.close(); }
  } catch (error) {
    if (error instanceof HTTPError) throw error;
    // Do not disclose local paths, filesystem layout, symlink targets or permissions.
    throw new HTTPError(404, 'not_found');
  }
}

export function createControlServer(config: Config, options: { store?: Store; apple?: AppleVerifier; clock?: () => number } = {}) {
  const namespace = JSON.stringify([config.mode, config.apple.environment ?? 'disabled', config.apple.bundleId ?? '', [...config.apple.products].sort()]);
  const store = options.store ?? new Store(config.database, namespace);
  const apple = options.apple ?? createAppleVerifier(config);
  const now = options.clock ?? Date.now;
  const rates = new Map<string, { resetAt: number; count: number }>();
  function requireAccess(req: IncomingMessage): Access {
    const token = bearer(req);
    const access = token ? store.access(token, now(), config.mode === 'development') : undefined;
    if (!access) throw new HTTPError(401, 'unauthorized');
    return access;
  }

  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 10_000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    try {
      const host = /^([a-zA-Z0-9.-]+|\[::1\])(?::[0-9]{1,5})?$/.exec(req.headers.host ?? '')?.[1]?.toLowerCase();
      if (!host || !config.allowedHosts.has(host)) throw new HTTPError(421, 'host_not_allowed');
      const path = req.url ?? '';
      if (!path.startsWith('/') || /[%\\?#\x00-\x20]/.test(path) || path.includes('/../') || path.includes('/./')) throw new HTTPError(400, 'invalid_path');
      // Remote IP only exists in this in-memory limiter; Forwarded/X-Forwarded-For are deliberately untrusted.
      const address = req.socket.remoteAddress ?? 'unknown';
      const time = now();
      let rate = rates.get(address);
      if (!rate || rate.resetAt <= time) {
        if (rates.size >= 10_000) {
          for (const [key, value] of rates) if (value.resetAt <= time) rates.delete(key);
          if (rates.size >= 10_000) throw new HTTPError(503, 'busy');
        }
        rate = { resetAt: time + 60_000, count: 0 }; rates.set(address, rate);
      }
      if (++rate.count > 120) throw new HTTPError(429, 'rate_limited');

      if (req.method === 'GET' && path === '/health') {
        reply(res, 200, { status: 'ok', mode: config.mode, purchases: apple.purchasesReady ? 'configured' : 'disabled', pir: 'external_service_required' });
      } else if ((req.method === 'GET' || req.method === 'HEAD') && artifactPattern.test(path)) {
        await artifact(req, res, config, path);
      } else if (req.method === 'POST' && path === '/v1/development/authorize') {
        if (config.mode !== 'development') throw new HTTPError(404, 'not_found');
        if (!config.developmentToken) throw new HTTPError(503, 'development_auth_not_configured');
        if (!secretMatches(bearer(req), config.developmentToken)) throw new HTTPError(401, 'unauthorized');
        exactKeys(await readJSON(req), []);
        const issued = store.development(now());
        reply(res, 201, { userToken: issued.token, tokenExpiresAt: issued.expiresAt, source: 'development', developmentOnly: true });
      } else if (req.method === 'POST' && path === '/v1/entitlements/exchange') {
        if (!apple.purchasesReady) throw new HTTPError(503, 'apple_purchases_not_configured');
        const transaction = await apple.exchange(jws(await readJSON(req), 'signedTransactionInfo'));
        store.observe(transaction);
        const expiresAt = store.entitlement(transaction.originalId, now());
        if (!expiresAt || transaction.revokedAt !== null || transaction.upgraded || transaction.expiresAt <= now()) throw new HTTPError(403, 'no_active_entitlement');
        const issued = store.issue(transaction.originalId, 'apple', expiresAt, now());
        reply(res, 200, { userToken: issued.token, tokenExpiresAt: issued.expiresAt, entitlementExpiresAt: expiresAt, source: 'apple' });
      } else if (req.method === 'POST' && path === '/v1/entitlements/refresh') {
        const access = requireAccess(req);
        exactKeys(await readJSON(req), []);
        // This is a local status check. Renewing credentials requires re-exchange of current StoreKit data + Apple lookup.
        reply(res, 200, { active: true, source: access.source, entitlementExpiresAt: access.expiresAt, tokenExpiresAt: access.tokenExpiresAt });
      } else if (req.method === 'POST' && path === '/v1/app-store/notifications') {
        if (!apple.notificationsReady) throw new HTTPError(503, 'apple_notifications_not_configured');
        const notification = await apple.notification(jws(await readJSON(req), 'signedPayload'));
        const inserted = store.recordNotification(notification);
        reply(res, 200, { accepted: true, duplicate: !inserted });
      } else if (req.method === 'POST' && path === '/internal/issuer/authorize') {
        if (!config.issuerSecret) throw new HTTPError(503, 'issuer_adapter_not_configured');
        if (!secretMatches(bearer(req), config.issuerSecret)) throw new HTTPError(401, 'unauthorized');
        const body = await readJSON(req);
        exactKeys(body, ['userToken']);
        if (typeof body.userToken !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(body.userToken)) throw new HTTPError(400, 'invalid_user_token');
        const access = store.access(body.userToken, now(), config.mode === 'development');
        if (!access) throw new HTTPError(401, 'unauthorized');
        // No original transaction/user ID is returned to the issuer, and this route is never used for /queries.
        reply(res, 200, { authorized: true, expiresAt: Math.min(access.expiresAt, access.tokenExpiresAt) });
      } else if (req.method === 'POST' && path === '/v1/feedback') {
        requireAccess(req);
        const payload = validateFeedback(await readJSON(req));
        const id = store.feedback(payload, now());
        reply(res, 202, { accepted: true, id });
      } else {
        throw new HTTPError(404, 'not_found');
      }
    } catch (error) {
      // Never serialize error.message/stack from Apple, request bodies, Authorization, or filesystem errors.
      if (res.headersSent) { res.destroy(); return; }
      res.setHeader('Connection', 'close');
      const expected = error instanceof HTTPError;
      reply(res, expected ? error.status : 500, { error: expected ? error.code : 'internal_error' });
    }
  });
  server.maxRequestsPerSocket = 100;
  server.keepAliveTimeout = 5000;
  server.on('close', () => { if (!options.store) store.close(); });
  return server;
}
