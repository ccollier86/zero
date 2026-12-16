/** Atomic rotating refresh-token families for public native clients. */

import type { Statement } from 'bun:sqlite';
import type { ReactiveDB } from '../../sync/reactive-db';
import { hashToken } from '../../tokens/token-utils';
import type { NativeSessionRecord, PreparedNativeSession } from './native-auth-records';
import { requireNativeLifetime } from './native-credential-lifetime';
import { NativePendingRefreshStore } from './native-pending-refresh-store';
import { toNativeSession } from './native-row-mappers';
import {
  NativeSessionPolicyStore,
  type NativeRotationReadiness,
  type NativeSessionStoreOptions,
} from './native-session-policy-store';
import {
  NativeSessionAccessStore,
  type NativeFamilyAccess,
} from './native-session-access-store';
import type { AuthPlatformCodeEmitter } from '../auth-observability';
import { invokeSynchronousAuthCallback } from '../auth-synchronous-callback';
import type { NativeTokenResult } from './native-auth-service-types';
import type { NativeRefreshProof } from './native-refresh-proof';
import {
  BOUND_REFRESH_HASH_PREFIX, boundRefreshHash, NativeRefreshRecoveryStore,
} from './native-refresh-recovery-store';

export type NativeRotationResult = 'rotated' | 'reused' | 'throttled' | 'exhausted' | 'proof-required';

interface RecoverableRotation {
  rawToken: string;
  current: NativeSessionRecord;
  proof: NativeRefreshProof;
  encryptionKey: string;
  admit: (session: NativeSessionRecord) => boolean;
  admitFamily?: (session: NativeSessionRecord) => boolean;
  admitOrphan?: (session: NativeSessionRecord) => boolean;
  successor?: {
    session: PreparedNativeSession;
    reply: NativeTokenResult;
    accessExpiresAt: number;
    identityExpiresAt: number;
  };
}

type NativeRecoverableRotationResult =
  | { status: 'rotated' | 'recovered'; reply: NativeTokenResult }
  | { status: 'proof-required' | 'invalid' | 'reused' | 'throttled' };

export class NativeSessionStore {
  private readonly insertStatement: Statement;
  private readonly getByHash: Statement;
  private readonly getById: Statement;
  private readonly recovery: NativeRefreshRecoveryStore;
  private readonly pending: NativePendingRefreshStore;
  private readonly consumeStatement: Statement;
  private readonly revokeFamilyStatement: Statement;
  private readonly hasOwnedBoundFamily: Statement;
  private readonly deleteOwnedFamily: Statement;
  private readonly access: NativeSessionAccessStore;
  private readonly policy: NativeSessionPolicyStore;
  private assertRuntimeProfileCurrent: () => void = () => {};

  constructor(
    private readonly db: ReactiveDB,
    options: NativeSessionStoreOptions | number = {},
    private readonly emitCode?: AuthPlatformCodeEmitter,
  ) {
    const resolved = typeof options === 'number' ? { cleanupBatchSize: options } : options;
    this.policy = new NativeSessionPolicyStore(db, resolved);
    this.access = new NativeSessionAccessStore(db, () => this.policy.now());
    this.insertStatement = db.prepare(`INSERT INTO _auth_native_sessions
      (token_id, family_id, user_id, client_id, token_hash, scope,
       auth_generation, mfa_verified_at, scope_kind, scope_id, tenant_id, membership_id,
       tenant_authorization_generation, membership_authorization_generation,
       expires_at, created_at, rotation_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const readSession = `SELECT sessions.*, keys.thumbprint AS refresh_thumbprint, keys.spent_attempt_hash
      FROM _auth_native_sessions sessions
      LEFT JOIN _auth_native_refresh_keys keys ON keys.token_id = sessions.token_id`;
    this.getByHash = db.prepare(readSession + ' WHERE sessions.token_hash IN (?, ?) LIMIT 1');
    this.getById = db.prepare(readSession + ' WHERE sessions.token_id = ?');
    this.recovery = new NativeRefreshRecoveryStore(db);
    this.pending = new NativePendingRefreshStore(db);
    this.consumeStatement = db.prepare(`UPDATE _auth_native_sessions
      SET consumed_at = ?, replaced_by = ?
      WHERE token_id = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?
      RETURNING token_id`);
    this.revokeFamilyStatement = db.prepare(`UPDATE _auth_native_sessions
      SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL
      RETURNING token_id`);
    this.hasOwnedBoundFamily = db.prepare(`SELECT 1 FROM _auth_native_sessions sessions
      JOIN _auth_native_refresh_keys keys ON keys.token_id = sessions.token_id
      WHERE sessions.family_id = ? AND sessions.user_id = ? AND instr(sessions.token_hash, ?) = 1
      LIMIT 1`);
    this.deleteOwnedFamily = db.prepare(`DELETE FROM _auth_native_sessions
      WHERE family_id = ? AND user_id = ? RETURNING token_id`);
  }

  setRuntimeProfileGuard(guard: () => void): void {
    this.assertRuntimeProfileCurrent = guard;
  }

  assertCurrentProfile(): void {
    invokeSynchronousAuthCallback(this.assertRuntimeProfileCurrent, {
      component: 'native-session-store',
      invariant: 'runtime-profile-guard-async',
      message: '[auth] Native session runtime profile guard must be synchronous.',
      emitCode: this.emitCode,
    });
  }

  get(rawToken: string): NativeSessionRecord | null {
    this.assertCurrentProfile();
    return this.readSession(this.getByHash.get(boundRefreshHash(rawToken), hashToken(rawToken)));
  }

  consumeCodeAndInsert(
    consumeCode: () => boolean,
    session: PreparedNativeSession,
    admit: () => boolean = () => true,
    proof?: NativeRefreshProof,
  ): boolean {
    return this.db.transaction(() => {
      this.assertCurrentProfile();
      const admitted = this.invokeBooleanCallback(
        admit,
        'initial-admission-async',
        '[auth] Native session admission must be synchronous.',
      );
      if (!admitted) return false;
      if (proof && (proof.thumbprint !== session.refreshKeyThumbprint
        || !this.recovery.claimProof(proof, this.policy.now()))) return false;
      const consumed = this.invokeBooleanCallback(
        consumeCode,
        'authorization-code-consumer-async',
        '[auth] Native authorization code consumption must be synchronous.',
      );
      if (!consumed) return false;
      this.policy.prepareInitial(session.userId, session.clientId);
      this.insert(session);
      return true;
    });
  }

  rotationReadiness(current: NativeSessionRecord): NativeRotationReadiness {
    this.assertCurrentProfile();
    return this.policy.rotationReadiness(current);
  }

  rotate(
    current: NativeSessionRecord,
    replacement: PreparedNativeSession,
    admit: () => boolean = () => true,
  ): NativeRotationResult {
    return this.db.transaction(() => {
      this.assertCurrentProfile();
      if (this.readSession(this.getById.get(current.tokenId))?.refreshProofRequired) return 'proof-required';
      if (!this.invokeBooleanCallback(
        admit,
        'rotation-admission-async',
        '[auth] Native session rotation admission must be synchronous.',
      )) {
        this.policy.revokeFamily(current.familyId);
        return 'reused';
      }
      const readiness = this.policy.rotationReadiness(current);
      if (readiness !== 'ready') {
        if (readiness === 'exhausted') this.policy.revokeFamily(current.familyId);
        return readiness;
      }
      const now = this.policy.now();
      const consumed = this.consumeStatement.get(
        now, replacement.tokenId, current.tokenId, now,
      ) as { token_id: string } | null;
      if (consumed?.token_id !== current.tokenId) {
        this.policy.revokeFamily(current.familyId);
        return 'reused';
      }
      this.insert(replacement);
      return 'rotated';
    });
  }

  /** Avoid pre-signing on short receipt hits. This lookup grants no authority. */
  mayReplaceOrphan(current: NativeSessionRecord): boolean {
    this.assertCurrentProfile();
    return Boolean(current.replacedBy && this.pending.eligible(current, current.replacedBy, this.policy.now()));
  }

  /** Resolve a signed access identifier and atomically retire late recovery on first use. */
  acceptIssuedAccess(tokenId: string, familyId: string, commit: boolean): boolean | null {
    this.assertCurrentProfile();
    const now = this.policy.now();
    return commit
      ? this.pending.acceptAccess(tokenId, familyId, now)
      : this.pending.checkAccess(tokenId, familyId, now);
  }

  /** Admit one rotation, its encrypted result or an explicitly authorized orphan replacement. */
  rotateRecoverable(input: RecoverableRotation): NativeRecoverableRotationResult {
    return this.db.transaction(() => {
      this.assertCurrentProfile();
      const { proof, encryptionKey, successor } = input;
      const now = this.policy.now();
      this.recovery.cleanup(now, this.policy.config.cleanupBatchSize);
      const current = this.get(input.rawToken);
      if (!current || current.tokenId !== input.current.tokenId) return { status: 'invalid' };
      if (current.refreshProofRequired && current.refreshKeyThumbprint !== proof.thumbprint) {
        return { status: 'proof-required' };
      }
      if (!this.recovery.claimProof(proof, now)) return { status: 'proof-required' };
      if (current.expiresAt <= now || current.revokedAt !== null || !this.invokeBooleanCallback(
        () => input.admit(current),
        'rotation-admission-async',
        '[auth] Native session rotation admission must be synchronous.',
      )) {
        this.policy.revokeFamily(current.familyId);
        return { status: 'invalid' };
      }
      if (input.admitFamily && !this.checkInstallationAuthority(input.admitFamily, current)) {
        this.policy.revokeFamily(current.familyId);
        return { status: 'invalid' };
      }
      if (current.consumedAt !== null) {
        if (!current.refreshProofRequired || !current.replacedBy) return { status: 'invalid' };
        if (current.spentRefreshAttempt !== proof.attemptHash) {
          this.policy.revokeFamily(current.familyId);
          return { status: 'reused' };
        }
        const active = this.readSession(this.getById.get(current.replacedBy));
        if (!active || active.familyId !== current.familyId
          || active.refreshKeyThumbprint !== proof.thumbprint
          || active.consumedAt !== null || active.revokedAt !== null || active.expiresAt <= now
          || !this.invokeBooleanCallback(
            () => input.admit(active),
            'receipt-admission-async',
            '[auth] Native refresh receipt admission must be synchronous.',
          )) return { status: 'invalid' };
        const deliveredAt = this.policy.now();
        if (proof.expiresAt <= deliveredAt) return { status: 'proof-required' };
        const reply = this.recovery.recover(current, active.tokenId, proof, encryptionKey, deliveredAt);
        if (reply) return { status: 'recovered', reply };
        if (proof.version !== 2 || !input.admitFamily || !input.admitOrphan
          || !this.pending.eligible(current, active.tokenId, deliveredAt)) return { status: 'invalid' };
        if (!proof.nonceVerified) return { status: 'proof-required' };
        // Receipt expired after preflight. The next attempt can prepare outside the lock.
        if (!successor) return { status: 'throttled' };
        if (successor.session.refreshKeyThumbprint !== proof.thumbprint
          || active.rotationCount !== current.rotationCount + 1
          || active.expiresAt !== current.expiresAt
          || !this.checkInstallationAuthority(input.admitOrphan, active)) return { status: 'invalid' };
        this.pending.replace(current, active.tokenId, successor.session.tokenId);
      } else {
        // A valid proof over this successor confirms receipt even if rotation is throttled.
        this.pending.acknowledge(current.tokenId);
        const readiness = this.policy.rotationReadiness(current);
        if (readiness === 'throttled') return { status: 'throttled' };
        if (readiness === 'exhausted') {
          this.policy.revokeFamily(current.familyId);
          return { status: 'invalid' };
        }
        if (!successor || successor.session.refreshKeyThumbprint !== proof.thumbprint) return { status: 'invalid' };
        const consumed = this.consumeStatement.get(now, successor.session.tokenId, current.tokenId, now);
        if (!consumed) return { status: 'invalid' };
      }
      this.insert(successor.session);
      const committedAt = this.policy.now();
      if (proof.expiresAt <= committedAt) throw new Error('Native proof expired before commit.');
      const reply = {
        ...successor.reply, expires_in: requireNativeLifetime(successor, committedAt),
      };
      const recoverAfter = this.recovery.commitRotation({
        current, successorId: successor.session.tokenId, proof, now: committedAt, reply, encryptionKey,
        accessExpiresAt: successor.accessExpiresAt, identityExpiresAt: successor.identityExpiresAt,
      });
      if (proof.version === 2 && input.admitFamily && input.admitOrphan) {
        this.pending.record(current, successor.session.tokenId, recoverAfter);
      }
      return { status: current.consumedAt === null ? 'rotated' : 'recovered', reply };
    });
  }

  /** Check the binding and spend a fresh proof before non-rotation token use. */
  authorizeRefreshProof(
    session: NativeSessionRecord, proof?: NativeRefreshProof,
    admitFamily?: (session: NativeSessionRecord) => boolean,
  ): 'authorized' | 'denied' | 'proof-required' {
    return this.db.transaction(() => {
      this.assertCurrentProfile();
      const current = this.readSession(this.getById.get(session.tokenId));
      if (!current) return 'denied';
      if (!current.refreshProofRequired) return 'authorized';
      if (!proof || current.refreshKeyThumbprint !== proof.thumbprint) return 'proof-required';
      const now = this.policy.now();
      this.recovery.cleanup(now, this.policy.config.cleanupBatchSize);
      if (!this.recovery.claimProof(proof, now)) return 'proof-required';
      if (admitFamily && !this.checkInstallationAuthority(admitFamily, current)) return 'denied';
      this.pending.acknowledge(current.tokenId);
      return 'authorized';
    });
  }

  revokeOwnedBoundFamily(db: ReactiveDB, ownerUserId: string, familyId: string): number {
    this.assertCurrentProfile();
    if (db !== this.db || !this.db.getRawDatabase().inTransaction) {
      throw new Error('Native device revocation requires the Guardian database transaction.');
    }
    if (!this.hasOwnedBoundFamily.get(familyId, ownerUserId, BOUND_REFRESH_HASH_PREFIX)) return 0;
    return this.deleteOwnedFamily.all(familyId, ownerUserId).length;
  }

  revokeFamily(familyId: string, afterRevoke?: (deleted: number) => void): number {
    return this.db.transaction(() => {
      this.assertCurrentProfile();
      const deleted = this.policy.revokeFamily(familyId);
      if (deleted > 0 && afterRevoke) {
        invokeSynchronousAuthCallback(() => afterRevoke(deleted), {
          component: 'native-session-store',
          invariant: 'family-revoked-callback-async',
          message: '[auth] Native session revocation callback must be synchronous.',
          emitCode: this.emitCode,
        });
      }
      return deleted;
    });
  }

  /** Resolve a native access token against its current refresh-family boundary. */
  isFamilyActive(access: NativeFamilyAccess, now = this.policy.now()): boolean {
    this.assertCurrentProfile();
    return this.access.isActive(access, now);
  }

  resolveActiveFamily(
    access: NativeFamilyAccess,
    now = this.policy.now(),
  ): NativeSessionRecord | null {
    this.assertCurrentProfile();
    return this.access.resolveActive(access, now);
  }

  /** Atomically replace a tenant binding with a new refresh family. */
  switchFamily(
    current: NativeSessionRecord,
    replacement: PreparedNativeSession,
    admit: () => boolean,
    afterSwitch?: () => void,
    admitFamily?: (session: NativeSessionRecord) => boolean,
  ): boolean {
    return this.db.transaction(() => {
      this.assertCurrentProfile();
      const active = this.access.resolveActive({
        familyId: current.familyId,
        userId: current.userId,
        clientId: current.clientId,
        authGeneration: current.authGeneration,
      });
      const fresh = this.readSession(this.getById.get(current.tokenId));
      if (!active || active.tokenId !== current.tokenId || !fresh
        || fresh.refreshKeyThumbprint !== (current.refreshKeyThumbprint ?? null)
        || fresh.refreshKeyThumbprint !== (replacement.refreshKeyThumbprint ?? null)) return false;
      if (fresh.refreshProofRequired && admitFamily && !this.checkInstallationAuthority(admitFamily, fresh)) return false;
      if (!this.invokeBooleanCallback(
        admit,
        'switch-admission-async',
        '[auth] Native session switch admission must be synchronous.',
      )) return false;
      const now = this.policy.now();
      if (this.revokeFamilyStatement.all(now, current.familyId).length < 1) return false;
      this.policy.prepareInitial(replacement.userId, replacement.clientId);
      this.insert(replacement);
      if (afterSwitch) {
        invokeSynchronousAuthCallback(afterSwitch, {
          component: 'native-session-store',
          invariant: 'family-switched-callback-async',
          message: '[auth] Native session switch callback must be synchronous.',
          emitCode: this.emitCode,
        });
      }
      return true;
    });
  }

  needsRefreshRecoveryCleanup(): boolean {
    this.assertCurrentProfile();
    return this.recovery.needsCleanup(this.policy.now());
  }

  cleanupRefreshRecovery(): void {
    this.db.transaction(() => {
      this.assertCurrentProfile();
      this.recovery.cleanup(this.policy.now(), this.policy.config.cleanupBatchSize);
    });
  }

  cleanupExpired(now = this.policy.now()): number {
    return this.db.transaction(() => {
      this.assertCurrentProfile();
      this.recovery.cleanup(now, this.policy.config.cleanupBatchSize);
      return this.policy.cleanupExpired(now);
    });
  }

  private checkInstallationAuthority(
    authorize: (session: NativeSessionRecord) => boolean,
    session: NativeSessionRecord,
  ): boolean {
    try {
      const allowed = this.invokeBooleanCallback(
        () => authorize(session),
        'installation-authority-async',
        '[auth] Native installation authority must be checked synchronously.',
      );
      if (typeof allowed === 'boolean') return allowed;
    } catch {
      // Only an explicit boolean denial carries authority to retire a credential.
    }
    throw new Error('Native installation authority is unavailable.');
  }

  private readSession(value: unknown): NativeSessionRecord | null {
    if (!value) return null;
    const row = value as Record<string, unknown>;
    return {
      ...toNativeSession(row),
      refreshProofRequired: typeof row.token_hash === 'string'
        && row.token_hash.startsWith(BOUND_REFRESH_HASH_PREFIX),
      refreshKeyThumbprint: typeof row.refresh_thumbprint === 'string' ? row.refresh_thumbprint : null,
      spentRefreshAttempt: typeof row.spent_attempt_hash === 'string' ? row.spent_attempt_hash : null,
    };
  }

  private invokeBooleanCallback(
    callback: () => boolean,
    invariant: string,
    message: string,
  ): boolean {
    return invokeSynchronousAuthCallback(callback, {
      component: 'native-session-store',
      invariant,
      message,
      emitCode: this.emitCode,
    });
  }

  private insert(session: PreparedNativeSession): void {
    this.insertStatement.run(
      session.tokenId, session.familyId, session.userId, session.clientId,
      session.tokenHash, session.scope, session.authGeneration,
      session.mfaVerifiedAt,
      session.scopeKind ?? 'application', session.scopeId ?? 'application',
      session.tenantId ?? null, session.membershipId ?? null,
      session.tenantAuthorizationGeneration ?? null,
      session.membershipAuthorizationGeneration ?? null,
      session.expiresAt, session.createdAt, session.rotationCount,
    );
    if (session.refreshKeyThumbprint) this.recovery.insertBinding(session.tokenId, session.refreshKeyThumbprint);
  }
}

export type { NativeSessionStoreOptions } from './native-session-policy-store';
