import { readFileSync } from 'node:fs';
import { AppStoreServerAPIClient, Environment, SignedDataVerifier } from '@apple/app-store-server-library';
import type { JWSTransactionDecodedPayload } from '@apple/app-store-server-library';
import type { Config } from './config.ts';
import { HTTPError } from './errors.ts';

export type Transaction = {
  id: string;
  originalId: string;
  productId: string;
  expiresAt: number;
  signedAt: number;
  revokedAt: number | null;
  upgraded: boolean;
};
export type Notification = { id: string; signedAt: number; transaction?: Transaction };
export interface AppleVerifier {
  purchasesReady: boolean;
  notificationsReady: boolean;
  exchange(jws: string): Promise<Transaction>;
  notification(jws: string): Promise<Notification>;
}

function date(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function normalizeTransaction(payload: JWSTransactionDecodedPayload, config: Config['apple'], now = Date.now()): Transaction {
  if (!payload.transactionId || !/^[0-9]{1,64}$/.test(payload.transactionId)
      || !payload.originalTransactionId || !/^[0-9]{1,64}$/.test(payload.originalTransactionId)
      || payload.bundleId !== config.bundleId || payload.environment !== config.environment
      || !payload.productId || !config.products.has(payload.productId)
      || payload.type !== 'Auto-Renewable Subscription'
      || !date(payload.expiresDate) || !date(payload.signedDate)
      || payload.signedDate > now + 60_000
      || (payload.revocationDate !== undefined && !date(payload.revocationDate))) {
    throw new HTTPError(403, 'unsupported_or_invalid_transaction');
  }
  return {
    id: payload.transactionId, originalId: payload.originalTransactionId, productId: payload.productId,
    expiresAt: payload.expiresDate, signedAt: payload.signedDate,
    revokedAt: payload.revocationDate ?? null, upgraded: payload.isUpgraded === true,
  };
}

/** Production construction always uses the Apple verifier. Tests inject a verifier into createControlServer, never through environment. */
export function createAppleVerifier(config: Config): AppleVerifier {
  const c = config.apple;
  const ready = Boolean(c.environment && c.bundleId && c.products.size && c.rootCAFiles.length
    && (c.environment !== 'Production' || c.appAppleId));
  let verifier: SignedDataVerifier | undefined;
  let api: AppStoreServerAPIClient | undefined;
  if (ready) {
    const environment = c.environment === 'Production' ? Environment.PRODUCTION : Environment.SANDBOX;
    // Online OCSP/certificate-expiry checks cannot be disabled with an environment switch.
    verifier = new SignedDataVerifier(c.rootCAFiles.map(x => readFileSync(x)), true, environment, c.bundleId!, c.appAppleId);
    if (c.keyFile && c.keyId && c.issuerId) {
      api = new AppStoreServerAPIClient(readFileSync(c.keyFile, 'utf8'), c.keyId, c.issuerId, c.bundleId!, environment);
    }
  }
  return {
    purchasesReady: Boolean(verifier && api),
    notificationsReady: Boolean(verifier),
    async exchange(jws) {
      if (!verifier || !api) throw new HTTPError(503, 'apple_purchases_not_configured');
      let clientTransaction: Transaction;
      try {
        clientTransaction = normalizeTransaction(await verifier.verifyAndDecodeTransaction(jws), c);
      } catch (error) {
        if (error instanceof HTTPError) throw error;
        throw new HTTPError(401, 'invalid_apple_signature');
      }
      // A valid old JWS is not proof that a refund has not happened. Ask Apple's authenticated API,
      // then independently verify the returned JWS before exchanging it for a bearer token.
      let latest: string | undefined;
      try { latest = (await api.getTransactionInfo(clientTransaction.id)).signedTransactionInfo; }
      catch { throw new HTTPError(503, 'apple_lookup_unavailable'); }
      if (!latest) throw new HTTPError(503, 'apple_lookup_unavailable');
      let authoritative: Transaction;
      try { authoritative = normalizeTransaction(await verifier.verifyAndDecodeTransaction(latest), c); }
      catch { throw new HTTPError(503, 'apple_lookup_verification_failed'); }
      if (authoritative.id !== clientTransaction.id || authoritative.originalId !== clientTransaction.originalId
          || authoritative.signedAt < clientTransaction.signedAt) throw new HTTPError(503, 'apple_lookup_mismatch');
      return authoritative;
    },
    async notification(jws) {
      if (!verifier) throw new HTTPError(503, 'apple_notifications_not_configured');
      try {
        const payload = await verifier.verifyAndDecodeNotification(jws);
        if (!payload.notificationUUID || !/^[0-9a-f-]{36}$/i.test(payload.notificationUUID)
            || !date(payload.signedDate) || payload.signedDate > Date.now() + 60_000
            || payload.version !== '2.0') throw new HTTPError(400, 'invalid_notification');
        const signedTransaction = payload.data?.signedTransactionInfo;
        const transaction = signedTransaction
          ? normalizeTransaction(await verifier.verifyAndDecodeTransaction(signedTransaction), c)
          : undefined;
        // Unknown notification kinds never grant access merely by their name. A valid transaction is required.
        // Refund/revoke payloads without an actual revocation are rejected for investigation/retry.
        if (['REFUND', 'REVOKE'].includes(payload.notificationType ?? '') && (!transaction || transaction.revokedAt === null)) {
          throw new HTTPError(400, 'missing_revocation');
        }
        return { id: payload.notificationUUID, signedAt: payload.signedDate, transaction };
      } catch (error) {
        if (error instanceof HTTPError) throw error;
        throw new HTTPError(401, 'invalid_apple_signature');
      }
    },
  };
}
