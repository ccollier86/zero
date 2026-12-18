/** Short-lived, browser-bound OAuth transactions in the private Guardian database. */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import type { ReactiveDB } from '../sync/reactive-db';
import type { SocialAuthorization, SocialIdentity, SocialProviderId } from './auth-social-providers';
import type { SocialRuntime } from './auth-social-config';
import { normalizeAbsoluteLocalPath } from './local-path';
import { AuthError } from './types';

export interface SocialAttempt {
  readonly returnTo: string;
  readonly link?: string;
}
export interface SocialResult extends SocialAttempt {
  readonly identity?: SocialIdentity;
  readonly proof?: { userId: string; authGeneration: number };
  readonly error?: 'SOCIAL_FAILED' | 'SOCIAL_CANCELLED';
}

const lifetime = 600;
const capacity = 4096;
const opaque = /^[A-Za-z0-9_-]{43}$/;
export const socialRandom = () => randomBytes(32).toString('base64url');
export const socialDigest = (value: string) => createHash('sha256').update(value).digest('base64url');

export function expired(): AuthError {
  return new AuthError('Sign-in expired. Please start again.', 'SOCIAL_EXPIRED', 400);
}

/** A pinned absolute redirect prevents normalized paths from becoming network-path references. */
export function socialReturnUrl(origin: string, path: string, provider: SocialProviderId, attemptId: string): string {
  const safe = normalizeAbsoluteLocalPath(path);
  if (!safe) throw expired();
  const url = new URL(safe, origin);
  if (url.searchParams.has('zero_social') || url.pathname.startsWith('/auth/social/')) {
    throw expired();
  }
  url.searchParams.set('zero_social', provider + '.' + attemptId);
  return url.href;
}

/** No plaintext browser proof, verifier, provider profile or redirect is stored in SQLite. */
export class SocialFlow {
  private readonly name: string;
  private readonly id: string;
  private readonly key: Buffer;
  private readonly secure: boolean;
  private readonly browser: string;

  constructor(
    private readonly runtime: SocialRuntime & { db: ReactiveDB },
    readonly provider: SocialProviderId,
    request?: Request,
  ) {
    const credentials = runtime.credentials[provider]!;
    this.secure = runtime.origin.startsWith('https:');
    const scope = socialDigest(JSON.stringify([runtime.origin, provider, credentials.clientId]));
    this.name = (this.secure ? '__Host-' : '') + 'zero_social_' + scope.slice(0, 16);
    if (request) {
      const entries = (request.headers.get('cookie') ?? '').split(';')
        .map(v => v.trim()).filter(v => v.startsWith(this.name + '='));
      const value = entries[0]?.slice(this.name.length + 1);
      if (entries.length !== 1 || !value || !opaque.test(value)) throw expired();
      this.browser = value;
    } else {
      this.browser = socialRandom();
    }
    this.id = socialDigest(scope + this.browser);
    this.key = createHmac('sha256', credentials.clientSecret).update('zero-social-v1:' + this.id + this.browser).digest();
  }

  /** Public correlation only. A stale tab must never consume a newer browser's proof. */
  get attemptId(): string {
    return socialDigest('return:' + this.id);
  }

  assertAttempt(attemptId: string): void {
    if (this.attemptId !== attemptId) throw expired();
  }

  cookie(clear = false): string {
    return this.name + '=' + (clear ? '' : this.browser) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age='
      + (clear ? 0 : lifetime) + (this.secure ? '; Secure' : '');
  }

  /** Domain-separated PKCE and nonce values never need storage. */
  authorization(state: string): SocialAuthorization {
    const derive = (tag: string) => createHmac('sha256', this.key).update(tag + state).digest('base64url');
    return {
      provider: this.provider, credentials: this.runtime.credentials[this.provider]!,
      redirectUri: this.runtime.origin + '/auth/social/' + this.provider + '/callback',
      state, nonce: derive('nonce:'), verifier: derive('pkce:'),
    };
  }

  /** Called under commit admission. Expiry maintenance touches a bounded indexed batch. */
  start(state: string, attempt: SocialAttempt): void {
    const { db } = this.runtime;
    const now = Date.now();
    db.transaction(() => {
      db.prepare('DELETE FROM _auth_social_flows WHERE id IN (SELECT id FROM _auth_social_flows WHERE expires_at <= ? ORDER BY expires_at LIMIT 64)').run(now);
      if (db.prepare('SELECT 1 FROM _auth_social_flows LIMIT 1 OFFSET ?').get(capacity - 1)) {
        throw new AuthError('Sign-in temporarily unavailable', 'SOCIAL_BUSY', 429);
      }
      db.prepare("INSERT INTO _auth_social_flows (id, provider, state_hash, phase, payload, expires_at, created_at) VALUES (?, ?, ?, 'pending', ?, ?, ?)")
        .run(this.id, this.provider, socialDigest(state), this.seal(attempt), now + lifetime * 1000, now);
    });
  }

  /** Claim before any provider network I/O. Duplicate callbacks cannot exchange a second code. */
  claim(state: string): SocialAttempt {
    if (!opaque.test(state)) throw expired();
    const row = this.runtime.db.prepare("UPDATE _auth_social_flows SET phase = 'claimed' WHERE id = ? AND provider = ? AND state_hash = ? AND phase = 'pending' AND expires_at > ? RETURNING payload")
      .get(this.id, this.provider, socialDigest(state), Date.now());
    return this.open(row);
  }

  advance(from: 'claimed' | 'ready', to: 'ready' | 'signup', result: SocialResult): void {
    if (this.runtime.db.prepare('UPDATE _auth_social_flows SET phase = ?, payload = ? WHERE id = ? AND provider = ? AND phase = ? AND expires_at > ?')
      .run(to, this.seal(result), this.id, this.provider, from, Date.now()).changes !== 1) throw expired();
  }

  read(phase: 'ready' | 'signup'): SocialResult {
    return this.open(this.runtime.db.prepare('SELECT payload FROM _auth_social_flows WHERE id = ? AND provider = ? AND phase = ? AND expires_at > ?')
      .get(this.id, this.provider, phase, Date.now()));
  }

  /** The final consume must win inside the same transaction as any new binding. */
  consume(phase: 'ready' | 'signup'): void {
    if (this.runtime.db.prepare('DELETE FROM _auth_social_flows WHERE id = ? AND provider = ? AND phase = ? AND expires_at > ?')
      .run(this.id, this.provider, phase, Date.now()).changes !== 1) throw expired();
  }

  private seal(value: SocialResult): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
  }

  private open(row: unknown): SocialResult {
    try {
      const data = Buffer.from((row as { payload: string }).payload, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'));
    } catch { throw expired(); }
  }
}
