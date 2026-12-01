import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Transaction, Notification } from './apple.ts';

export type Access = { originalId: string; expiresAt: number; source: 'apple' | 'development'; tokenExpiresAt: number };
export function hashToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }

/** Single-node SQLite deployment. No signed payloads, browsing URLs, raw tokens, IP addresses or request logs are persisted. */
export class Store {
  db: DatabaseSync;
  constructor(filename: string, namespace = 'isolated-test') {
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    if (filename !== ':memory:') chmodSync(filename, 0o600);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY, original_id TEXT NOT NULL, product_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL, signed_at INTEGER NOT NULL,
        revoked_at INTEGER, upgraded INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS transactions_original ON transactions(original_id);
      CREATE TABLE IF NOT EXISTS tokens (
        hash TEXT PRIMARY KEY, original_id TEXT NOT NULL, source TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, signed_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS feedback (
        id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, payload TEXT NOT NULL
      );
    `);
    this.db.prepare('INSERT OR IGNORE INTO metadata VALUES (?, ?)').run('namespace', namespace);
    if (this.db.prepare('SELECT value FROM metadata WHERE key=?').get('namespace')?.value !== namespace) {
      this.db.close();
      throw new Error('Control database belongs to another mode, Apple environment, bundle or product configuration; use a separate database');
    }
  }

  observe(t: Transaction): void {
    // Per-transaction ordering prevents an old signed grant from overwriting a refund.
    // Revocation is sticky for this transaction; a subsequent renewal has a different ID.
    this.db.prepare(`INSERT INTO transactions VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        expires_at=excluded.expires_at,
        signed_at=excluded.signed_at,
        revoked_at=COALESCE(transactions.revoked_at, excluded.revoked_at),
        upgraded=MAX(transactions.upgraded, excluded.upgraded)
      WHERE excluded.signed_at >= transactions.signed_at
        AND excluded.original_id=transactions.original_id AND excluded.product_id=transactions.product_id
    `).run(t.id, t.originalId, t.productId, t.expiresAt, t.signedAt, t.revokedAt, t.upgraded ? 1 : 0);
  }

  recordNotification(n: Notification): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const insertion = this.db.prepare('INSERT OR IGNORE INTO notifications VALUES (?, ?)').run(n.id, n.signedAt);
      if (insertion.changes && n.transaction) this.observe(n.transaction);
      this.db.exec('COMMIT');
      return Boolean(insertion.changes);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  entitlement(originalId: string, now: number): number | undefined {
    const row = this.db.prepare(`SELECT MAX(expires_at) AS expires_at FROM transactions
      WHERE original_id=? AND revoked_at IS NULL AND upgraded=0 AND expires_at>?`).get(originalId, now);
    return typeof row?.expires_at === 'number' ? row.expires_at : undefined;
  }

  issue(originalId: string, source: Access['source'], expiresAt: number, now: number): { token: string; expiresAt: number } {
    const token = randomBytes(32).toString('base64url');
    const tokenExpiresAt = Math.min(expiresAt, now + 7 * 86400_000);
    this.db.prepare('DELETE FROM tokens WHERE expires_at<=?').run(now);
    // Limit restore/exchange sessions for one original purchase; no token is derived from the transaction ID.
    this.db.prepare(`DELETE FROM tokens WHERE hash IN (
      SELECT hash FROM tokens WHERE original_id=? ORDER BY expires_at DESC LIMIT -1 OFFSET 9
    )`).run(originalId);
    this.db.prepare('INSERT INTO tokens VALUES (?, ?, ?, ?)').run(hashToken(token), originalId, source, tokenExpiresAt);
    return { token, expiresAt: tokenExpiresAt };
  }

  development(now: number) {
    return this.issue(`development:${randomUUID()}`, 'development', now + 3600_000, now);
  }

  access(token: string, now: number, developmentAllowed: boolean): Access | undefined {
    const row = this.db.prepare('SELECT * FROM tokens WHERE hash=? AND expires_at>?').get(hashToken(token), now);
    if (!row || typeof row.original_id !== 'string' || typeof row.expires_at !== 'number') return undefined;
    if (row.source === 'development') {
      return developmentAllowed ? { originalId: row.original_id, expiresAt: row.expires_at, source: 'development', tokenExpiresAt: row.expires_at } : undefined;
    }
    if (row.source !== 'apple') return undefined;
    const expiresAt = this.entitlement(row.original_id, now);
    return expiresAt ? { originalId: row.original_id, expiresAt, source: 'apple', tokenExpiresAt: row.expires_at } : undefined;
  }

  feedback(payload: object, now: number): string {
    this.db.prepare('DELETE FROM feedback WHERE created_at<?').run(now - 30 * 86400_000);
    const id = randomUUID();
    this.db.prepare('INSERT INTO feedback VALUES (?, ?, ?)').run(id, now, JSON.stringify(payload));
    return id;
  }

  close(): void { this.db.close(); }
}
