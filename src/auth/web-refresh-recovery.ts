/** Browser-only proof and sealed receipts. Never treat a receipt as authority. */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { calculateJwkThumbprint, decodeJwt, decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import type { ReactiveDB } from '../sync/reactive-db';
import { hashToken } from '../tokens/token-utils';
import type { AuthSessionRecord } from './auth-session-types';
import type { RefreshTokenRecord, TokenPair } from './types';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const windowMs = 120_000;
export type WebRefreshRequest = { refreshToken: string; attemptId: string; proof: string };
export type WebRefreshProofOfPossession = { binding: string; nonce: string; expiresAt: number };

export async function verifyWebRefresh(
  request: WebRefreshRequest, endpoint: string,
): Promise<WebRefreshProofOfPossession | null> {
  const { proof, attemptId, refreshToken } = request;
  if (!uuid.test(attemptId) || !proof || proof.length > 2048) return null;
  try {
    const header = decodeProtectedHeader(proof);
    const key = header.jwk;
    if (header.typ !== 'zero-web-refresh+jwt' || header.alg !== 'ES256'
      || Object.keys(header).some(k => !['typ', 'alg', 'jwk'].includes(k))
      || !key || key.kty !== 'EC' || key.crv !== 'P-256'
      || Object.keys(key).some(k => !['kty', 'crv', 'x', 'y'].includes(k))
      || ![key.x, key.y].every(v => typeof v === 'string' && v.length === 43
        && Buffer.from(v, 'base64url').toString('base64url') === v)) return null;
    const { payload } = await jwtVerify(proof, await importJWK(key, 'ES256'), { algorithms: ['ES256'] });
    const now = Math.floor(Date.now() / 1000);
    if (payload.htm !== 'POST' || payload.htu !== endpoint || payload.attemptId !== attemptId
      || payload.tokenHash !== createHash('sha256').update(refreshToken).digest('base64url')
      || typeof payload.iat !== 'number' || !Number.isSafeInteger(payload.iat)
      || payload.iat <= now - 60 || payload.iat > now + 5
      || typeof payload.jti !== 'string' || !uuid.test(payload.jti)) return null;
    const thumbprint = await calculateJwkThumbprint(key);
    return {
      binding: hashToken(JSON.stringify([thumbprint, attemptId, endpoint])),
      nonce: hashToken(thumbprint + '.' + payload.jti),
      expiresAt: (payload.iat + 60) * 1000,
    };
  } catch {
    return null;
  }
}

interface Receipt {
  predecessor_id: string;
  successor_id: string;
  binding: string;
  auth_generation: number;
  session_generation: number;
  expires_at: number;
  ciphertext: string;
}

function aad(record: RefreshTokenRecord, receipt: Omit<Receipt, 'ciphertext'>): Buffer {
  return Buffer.from(JSON.stringify(['web-refresh-v2', record.userId, record.sessionId,
    record.tokenId, receipt.successor_id, receipt.binding, receipt.auth_generation,
    receipt.session_generation, receipt.expires_at]));
}

export class WebRefreshRecovery {
  private readonly insert;
  private readonly claim;
  private readonly find;
  private readonly purgeReceipts;
  private readonly purgeProofs;
  private readonly purgeChildren;
  private readonly purgeParents;
  private readonly key: Buffer;
  private nextPurge = 0;

  constructor(db: ReactiveDB) {
    const read = db.prepare("SELECT value FROM _auth_config WHERE key = 'web_refresh_sealing_v1'");
    let row = read.get() as { value: string } | null;
    if (!row) {
      db.prepare("INSERT OR IGNORE INTO _auth_config(key,value) VALUES ('web_refresh_sealing_v1',?)")
        .run(randomBytes(32).toString('base64url'));
      row = read.get() as { value: string } | null;
    }
    if (!row || !/^[\w-]{43}$/.test(row.value)) throw new Error('Invalid Guardian recovery key');
    this.key = Buffer.from(row.value, 'base64url');
    if (this.key.toString('base64url') !== row.value) throw new Error('Invalid Guardian recovery key');
    this.insert = db.prepare(`INSERT INTO _auth_web_refresh_receipts
      (predecessor_id,successor_id,binding,auth_generation,session_generation,expires_at,ciphertext)
      VALUES (?,?,?,?,?,?,?)`);
    this.claim = db.prepare(`INSERT INTO _auth_web_refresh_proofs(proof_hash,expires_at)
      VALUES (?,?) ON CONFLICT(proof_hash) DO NOTHING`);
    this.find = db.prepare('SELECT * FROM _auth_web_refresh_receipts WHERE predecessor_id=?');
    this.purgeReceipts = db.prepare(`DELETE FROM _auth_web_refresh_receipts WHERE predecessor_id IN
      (SELECT predecessor_id FROM _auth_web_refresh_receipts WHERE expires_at<=? ORDER BY expires_at LIMIT 64)`);
    this.purgeProofs = db.prepare(`DELETE FROM _auth_web_refresh_proofs WHERE proof_hash IN
      (SELECT proof_hash FROM _auth_web_refresh_proofs WHERE expires_at<=? ORDER BY expires_at LIMIT 64)`);
    // Bounded idle-free cleanup. Retain spent proofs to expiry; never drop a
    // parent with a live child or cascade an unbounded family on a request.
    this.purgeChildren = db.prepare(`DELETE FROM _refresh_tokens WHERE token_id IN
      (SELECT token_id FROM _refresh_tokens WHERE expires_at<=? ORDER BY expires_at LIMIT 64)`);
    this.purgeParents = db.prepare(`DELETE FROM _auth_sessions WHERE session_id IN
      (SELECT session_id FROM _auth_sessions WHERE expires_at<=? ORDER BY expires_at LIMIT 16)
      AND NOT EXISTS (SELECT 1 FROM _refresh_tokens t WHERE t.session_id=_auth_sessions.session_id)`);
  }

  // Run inside the same transaction as either the rotation or receipt read.
  claimOnce(proof: WebRefreshProofOfPossession, now: number): boolean {
    if (proof.expiresAt <= now) return false;
    if (now >= this.nextPurge) {
      const expired = this.purgeReceipts.run(now).changes;
      const nonces = this.purgeProofs.run(now).changes;
      const children = this.purgeChildren.run(now).changes;
      const parents = this.purgeParents.run(now).changes;
      this.nextPurge = expired === 64 || nonces === 64 || children === 64 || parents === 16 ? now : now + 5000;
    }
    return this.claim.run(proof.nonce, proof.expiresAt).changes === 1;
  }

  lookup(predecessorId: string): Receipt | null {
    return this.find.get(predecessorId) as Receipt | null;
  }

  // The SYSTEM file alone (including the sealing key) cannot open a reply.
  private derive(rawToken: string) {
    return createHmac('sha256', this.key).update(rawToken).digest();
  }

  seal(rawToken: string, record: RefreshTokenRecord, proof: WebRefreshProofOfPossession,
    session: AuthSessionRecord, generation: number, successor: string, pair: TokenPair): Receipt {
    const expires = Number(decodeJwt(pair.accessToken).exp) * 1000;
    if (!Number.isSafeInteger(expires)) throw new Error('Missing browser token expiry');
    const receipt = {
      predecessor_id: record.tokenId, successor_id: successor, binding: proof.binding,
      auth_generation: generation, session_generation: session.generation,
      expires_at: Math.min(Date.now() + windowMs, record.expiresAt, expires),
    };
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.derive(rawToken), iv);
    cipher.setAAD(aad(record, receipt));
    const ciphertext = Buffer.concat([iv, cipher.update(JSON.stringify(pair)), cipher.final(), cipher.getAuthTag()]);
    return { ...receipt, ciphertext: ciphertext.toString('base64url') };
  }

  persist(r: Receipt): void {
    this.insert.run(r.predecessor_id, r.successor_id, r.binding, r.auth_generation,
      r.session_generation, r.expires_at, r.ciphertext);
  }

  open(rawToken: string, record: RefreshTokenRecord, receipt: Receipt): TokenPair {
    const data = Buffer.from(receipt.ciphertext, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', this.derive(rawToken), data.subarray(0, 12));
    cipher.setAAD(aad(record, receipt));
    cipher.setAuthTag(data.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString()) as TokenPair;
  }
}
