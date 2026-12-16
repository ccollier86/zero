/** Private receipt and proof persistence. Call mutators inside the session transaction. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Statement } from 'bun:sqlite';
import type { ReactiveDB } from '../../sync/reactive-db';
import { accessSecondsRemaining } from './native-credential-lifetime';
import { hashToken } from '../../tokens/token-utils';
import type { NativeSessionRecord } from './native-auth-records';
import type { NativeTokenResult } from './native-auth-service-types';
import type { NativeRefreshProof } from './native-refresh-proof';

export const BOUND_REFRESH_HASH_PREFIX = 'dpop-v1:';
export const BOUND_REFRESH_TOKEN_PREFIX = 'zr1_';
export const REFRESH_RECOVERY_WINDOW_MS = 300_000;

interface NativeRefreshReceiptRow {
  predecessor_id: string;
  successor_id: string;
  ciphertext: string;
  expires_at: number;
}

export function boundRefreshHash(token: string): string {
  return BOUND_REFRESH_HASH_PREFIX + hashToken(token);
}

export class NativeRefreshRecoveryStore {
  private readonly retireLegacyHashes: Statement;
  private readonly insertKey: Statement;
  private readonly markSpent: Statement;
  private readonly insertReceipt: Statement;
  private readonly selectReceipt: Statement;
  private readonly insertProof: Statement;
  private readonly expireReceipts: Statement;
  private readonly expireProofs: Statement;
  private readonly hasExpired: Statement;

  constructor(db: ReactiveDB) {
    this.retireLegacyHashes = db.prepare(`UPDATE _auth_native_sessions
      SET token_hash = ? || token_hash WHERE family_id = ? AND instr(token_hash, ?) <> 1`);
    this.insertKey = db.prepare('INSERT INTO _auth_native_refresh_keys (token_id, thumbprint) VALUES (?, ?)');
    this.markSpent = db.prepare('UPDATE _auth_native_refresh_keys SET spent_attempt_hash = ? WHERE token_id = ?');
    this.insertReceipt = db.prepare(`INSERT INTO _auth_native_refresh_receipts
      (predecessor_id, successor_id, ciphertext, expires_at) VALUES (?, ?, ?, ?)`);
    this.selectReceipt = db.prepare(`SELECT predecessor_id, successor_id, ciphertext, expires_at
      FROM _auth_native_refresh_receipts WHERE predecessor_id = ? AND expires_at > ?`);
    this.insertProof = db.prepare(`INSERT INTO _auth_native_refresh_proofs (proof_hash, expires_at)
      VALUES (?, ?) ON CONFLICT (proof_hash) DO NOTHING RETURNING proof_hash`);
    this.expireReceipts = db.prepare(`DELETE FROM _auth_native_refresh_receipts WHERE predecessor_id IN
      (SELECT predecessor_id FROM _auth_native_refresh_receipts WHERE expires_at <= ? ORDER BY expires_at LIMIT ?)`);
    this.expireProofs = db.prepare(`DELETE FROM _auth_native_refresh_proofs WHERE proof_hash IN
      (SELECT proof_hash FROM _auth_native_refresh_proofs WHERE expires_at <= ? ORDER BY expires_at LIMIT ?)`);
    this.hasExpired = db.prepare(`SELECT 1
      WHERE EXISTS (SELECT 1 FROM _auth_native_refresh_receipts WHERE expires_at <= ?)
         OR EXISTS (SELECT 1 FROM _auth_native_refresh_proofs WHERE expires_at <= ?)`);
  }

  /** Spend the issuer nonce (if present) and proof ID until their server-side deadline. */
  claimProof(proof: NativeRefreshProof, now: number): boolean {
    if (proof.expiresAt <= now) return false;
    if (proof.nonceReplayHash && !this.insertProof.get(proof.nonceReplayHash, proof.expiresAt)) return false;
    return Boolean(this.insertProof.get(proof.replayHash, proof.expiresAt));
  }

  insertBinding(tokenId: string, thumbprint: string): void {
    this.insertKey.run(tokenId, thumbprint);
  }

  /** Save a short encrypted result and return the earliest safe late-recovery time. */
  commitRotation(input: {
    current: NativeSessionRecord;
    successorId: string;
    proof: NativeRefreshProof;
    reply: NativeTokenResult;
    accessExpiresAt: number;
    identityExpiresAt: number;
    encryptionKey: string;
    now: number;
  }): number {
    const { current, successorId, proof, accessExpiresAt, encryptionKey, now } = input;
    if (!current.refreshKeyThumbprint) {
      // Hide every legacy predecessor in this family from a rolled-back issuer.
      this.retireLegacyHashes.run(BOUND_REFRESH_HASH_PREFIX, current.familyId, BOUND_REFRESH_HASH_PREFIX);
      this.insertBinding(current.tokenId, proof.thumbprint);
    }
    this.markSpent.run(proof.attemptHash, current.tokenId);
    // Stop returning a receipt once the access lifetime rounds down to zero.
    const expiresAt = Math.min(
      now + REFRESH_RECOVERY_WINDOW_MS, current.expiresAt, accessExpiresAt - 999, input.identityExpiresAt,
    );
    if (expiresAt <= now) throw new Error('Native refresh result expired before commit.');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(encryptionKey, 'base64url'), iv);
    cipher.setAAD(receiptIdentity(current, successorId, proof, expiresAt));
    const ciphertext = Buffer.concat([
      iv,
      cipher.update(JSON.stringify({ reply: input.reply, accessExpiresAt }), 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64url');
    this.insertReceipt.run(current.tokenId, successorId, ciphertext, expiresAt);
    return expiresAt;
  }

  recover(
    current: NativeSessionRecord, successorId: string, proof: NativeRefreshProof,
    encryptionKey: string, now: number,
  ): NativeTokenResult | null {
    const receipt = this.selectReceipt.get(current.tokenId, now) as NativeRefreshReceiptRow | null;
    if (!receipt || receipt.successor_id !== successorId) return null;
    const ciphertext = Buffer.from(receipt.ciphertext, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', Buffer.from(encryptionKey, 'base64url'), ciphertext.subarray(0, 12));
    cipher.setAAD(receiptIdentity(current, successorId, proof, receipt.expires_at));
    cipher.setAuthTag(ciphertext.subarray(-16));
    const result = JSON.parse(Buffer.concat([
      cipher.update(ciphertext.subarray(12, -16)), cipher.final(),
    ]).toString('utf8')) as { reply: NativeTokenResult; accessExpiresAt: number };
    const remaining = accessSecondsRemaining(Math.min(current.expiresAt, result.accessExpiresAt), now);
    return remaining > 0 ? { ...result.reply, expires_in: remaining } : null;
  }

  needsCleanup(now: number): boolean {
    return Boolean(this.hasExpired.get(now, now));
  }

  cleanup(now: number, batchSize: number): void {
    this.expireReceipts.run(now, batchSize);
    this.expireProofs.run(now, batchSize);
  }
}

function receiptIdentity(
  predecessor: NativeSessionRecord, successorId: string, proof: NativeRefreshProof, expiresAt: number,
): Buffer {
  return Buffer.from(JSON.stringify([
    'native-refresh-receipt-v1', predecessor.tokenId, successorId, proof.tokenDigest,
    predecessor.familyId, predecessor.userId, predecessor.clientId, proof.thumbprint, proof.attemptHash,
    predecessor.scope, predecessor.authGeneration, predecessor.mfaVerifiedAt,
    predecessor.scopeKind, predecessor.scopeId, predecessor.tenantId, predecessor.membershipId,
    predecessor.tenantAuthorizationGeneration, predecessor.membershipAuthorizationGeneration,
    predecessor.expiresAt, expiresAt,
  ]));
}
