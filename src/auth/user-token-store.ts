/** Refresh/action-token persistence and replay lifecycle behind UserStore's stable API. */

import type { Statement } from 'bun:sqlite';
import { defineWebRefreshRecovery } from '../migrations/definitions/053_web_refresh_recovery_schema';
import type { ReactiveDB } from '../sync/reactive-db';
import type { AuthPlatformCodeEmitter } from './auth-observability';
import { invokeSynchronousAuthCallback } from './auth-synchronous-callback';
import { authTokenEligibleUserSql } from './auth-user-eligibility';
import type { AuthGenerationStore } from './auth-generation-store';
import type {
  AuthActionTokenRecord,
  AuthActionTokenType,
  RefreshTokenRecord,
  UserRecord,
} from './types';

interface RefreshTokenRow {
  token_id: string;
  user_id: string;
  session_id: string | null;
  token_hash: string;
  expires_at: number;
  created_at: number;
  revoked_at: number | null;
}

interface AuthActionTokenRow {
  token_id: string;
  user_id: string;
  type: AuthActionTokenType;
  token_hash: string;
  expires_at: number;
  consumed_at: number | null;
  created_at: number;
  created_by: string | null;
  metadata: string | null;
}

interface CountRow { count: number }

export interface RefreshTokenReplacement {
  tokenId: string;
  tokenHash: string;
  expiresAt: number;
  createdAt: number;
}

export interface AuthSessionRevoker {
  revoke(sessionId: string, reason: string, now?: number): boolean;
  revokeAllForUser(userId: string, reason: string, now?: number, generation?: number): number;
  deleteExpiredSessions?(now?: number): number;
}

export type RefreshTokenRotationResult = 'rotated' | 'replayed' | 'invalid';

interface UserTokenStoreHooks {
  refreshReplayPolicy: 'family' | 'account';
  mutation<T>(operation: () => T): T;
  assertCurrentProfile(): void;
  getUserById(userId: string): UserRecord | null;
  getSessionRevoker(): AuthSessionRevoker | null;
  emitCode?: AuthPlatformCodeEmitter;
}

const REFRESH_SESSION_REPLACEMENT_ROLLBACK = new Error(
  'refresh-session-replacement-rollback',
);

/**
 * Cohesive server-only bearer persistence. Identity CRUD remains in UserStore;
 * this collaborator owns refresh replay, action-token lifecycle, and cleanup.
 */
export class UserTokenStore {
  private readonly stmts: {
    insertRefreshToken: Statement;
    insertRefreshTokenIfCurrent: Statement;
    getRefreshTokenById: Statement;
    getRefreshTokenByHash: Statement;
    consumeRefreshToken: Statement;
    revokeRefreshToken: Statement;
    revokeAllUserTokens: Statement;
    deleteExpiredTokens: Statement;
    insertActionToken: Statement;
    getActionTokenByHash: Statement;
    consumeActionToken: Statement;
    deleteActionToken: Statement;
    countRecentActionTokens: Statement;
    deleteExpiredActionTokens: Statement;
    recordReplay: Statement;
    findHead: Statement;
    revokeChildren: Statement;
    retireHead: Statement;
    insertHead: Statement;
  };

  constructor(
    db: ReactiveDB,
    private readonly authGenerations: AuthGenerationStore,
    private readonly hooks: UserTokenStoreHooks,
  ) {
    defineWebRefreshRecovery(sql => db.exec(sql));
    this.stmts = {
      recordReplay: db.prepare(`INSERT INTO _auth_web_replay_decisions (token_id, decided_at)
        VALUES (?, ?) ON CONFLICT(token_id) DO NOTHING`),
      findHead: db.prepare(`SELECT source.status, source.revocation_reason,
          member.family_id, head.session_id AS head_id, head.status AS head_status
        FROM _auth_sessions source
        LEFT JOIN _auth_web_lineage member ON member.session_id = source.session_id
        LEFT JOIN _auth_web_lineage pointer ON pointer.family_id = member.family_id AND pointer.is_head = 1
        LEFT JOIN _auth_sessions head ON head.session_id = pointer.session_id AND head.user_id = source.user_id
        WHERE source.session_id = ? AND source.user_id = ?`),
      revokeChildren: db.prepare(`UPDATE _refresh_tokens SET revoked_at = ?
        WHERE session_id = ? AND user_id = ? AND revoked_at IS NULL`),
      retireHead: db.prepare(`INSERT INTO _auth_web_lineage(session_id, family_id, is_head)
        VALUES (?, ?, 0) ON CONFLICT(session_id) DO UPDATE SET is_head = 0
        WHERE is_head = 1 RETURNING family_id`),
      insertHead: db.prepare('INSERT INTO _auth_web_lineage(session_id, family_id, is_head) VALUES (?, ?, 1)'),
      insertRefreshToken: db.prepare(`
        INSERT INTO _refresh_tokens
          (token_id, user_id, session_id, token_hash, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `),
      insertRefreshTokenIfCurrent: db.prepare(`
        INSERT INTO _refresh_tokens
          (token_id, user_id, session_id, token_hash, expires_at, created_at)
        SELECT ?, users.user_id, ?, ?, ?, ? FROM users
        WHERE users.user_id = ?
          AND users.email = ?
          AND users.role = ?
          AND ${authTokenEligibleUserSql('users')}
          AND COALESCE((SELECT generation FROM _auth_user_generations
            WHERE user_id = users.user_id), 0) = ?
      `),
      getRefreshTokenById: db.prepare(
        'SELECT * FROM _refresh_tokens WHERE token_id = ?',
      ),
      getRefreshTokenByHash: db.prepare(
        'SELECT * FROM _refresh_tokens WHERE token_hash = ?',
      ),
      consumeRefreshToken: db.prepare(`
        UPDATE _refresh_tokens SET revoked_at = ?
        WHERE token_id = ? AND user_id = ? AND token_hash = ? AND session_id IS ?
          AND revoked_at IS NULL AND expires_at > ?
          AND COALESCE((SELECT generation FROM _auth_user_generations
            WHERE user_id = _refresh_tokens.user_id), 0) = ?
          AND EXISTS (SELECT 1 FROM users
            WHERE users.user_id = _refresh_tokens.user_id
              AND ${authTokenEligibleUserSql('users')})
      `),
      revokeRefreshToken: db.prepare(
        'UPDATE _refresh_tokens SET revoked_at = ? WHERE token_id = ?',
      ),
      revokeAllUserTokens: db.prepare(
        'UPDATE _refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      ),
      deleteExpiredTokens: db.prepare(
        `DELETE FROM _refresh_tokens
         WHERE expires_at < ? OR (session_id IS NULL AND revoked_at IS NOT NULL AND revoked_at < ?)`,
      ),
      insertActionToken: db.prepare(`
        INSERT INTO _auth_action_tokens (
          token_id, user_id, type, token_hash, expires_at,
          created_at, created_by, metadata
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `),
      getActionTokenByHash: db.prepare(
        'SELECT * FROM _auth_action_tokens WHERE token_hash = ?',
      ),
      consumeActionToken: db.prepare(
        `UPDATE _auth_action_tokens SET consumed_at = ?
         WHERE token_id = ? AND consumed_at IS NULL`,
      ),
      deleteActionToken: db.prepare(
        'DELETE FROM _auth_action_tokens WHERE token_id = ?',
      ),
      countRecentActionTokens: db.prepare(`
        SELECT COUNT(*) as count FROM _auth_action_tokens
        WHERE user_id = ? AND type = ? AND consumed_at IS NULL
          AND expires_at > ? AND created_at >= ?
      `),
      deleteExpiredActionTokens: db.prepare(`
        DELETE FROM _auth_action_tokens
        WHERE expires_at < ? OR (consumed_at IS NOT NULL AND consumed_at < ?)
      `),
    };
  }

  rotateRefreshTokenAtomically(
    current: RefreshTokenRecord,
    replacement: RefreshTokenReplacement,
    expectedAuthGeneration: number,
    now = Date.now(),
  ): RefreshTokenRotationResult {
    return this.hooks.mutation(() => {
      const consumed = this.stmts.consumeRefreshToken.run(
        now, current.tokenId, current.userId, current.tokenHash, current.sessionId, now, expectedAuthGeneration,
      );
      if (consumed.changes === 1) {
        this.insertRefresh(current.userId, current.sessionId, replacement);
        return 'rotated';
      }
      return this.resolveFailedRotation(current, now);
    });
  }

  replaceRefreshSessionAtomically(
    current: RefreshTokenRecord,
    replacement: RefreshTokenReplacement,
    replacementSessionId: string,
    expectedAuthGeneration: number,
    replaceParent: () => boolean,
    now = Date.now(),
  ): RefreshTokenRotationResult {
    try {
      return this.hooks.mutation(() => {
        const consumed = this.stmts.consumeRefreshToken.run(
          now, current.tokenId, current.userId, current.tokenHash, current.sessionId, now, expectedAuthGeneration,
        );
        if (consumed.changes === 1) {
          if (!invokeSynchronousAuthCallback(replaceParent, {
            component: 'user-token-store',
            invariant: 'refresh-parent-replacement-async',
            message: '[auth] Refresh parent replacement must be synchronous.',
            emitCode: this.hooks.emitCode,
          })) throw REFRESH_SESSION_REPLACEMENT_ROLLBACK;
          if (!current.sessionId) throw REFRESH_SESSION_REPLACEMENT_ROLLBACK;
          const root = this.stmts.retireHead.get(current.sessionId, current.sessionId) as { family_id: string } | null;
          if (!root) throw REFRESH_SESSION_REPLACEMENT_ROLLBACK;
          this.stmts.insertHead.run(replacementSessionId, root.family_id);
          this.insertRefresh(current.userId, replacementSessionId, replacement);
          return 'rotated';
        }
        return this.resolveFailedRotation(current, now);
      });
    } catch (error) {
      if (error === REFRESH_SESSION_REPLACEMENT_ROLLBACK) return 'invalid';
      throw error;
    }
  }

  invalidateRefreshTokenReplay(userId: string, now = Date.now()): void {
    this.hooks.mutation(() => this.invalidateRefreshReplay(userId, now));
  }

  rejectSpentRefresh(record: RefreshTokenRecord): void {
    this.hooks.mutation(() => {
      const latest = this.getRefreshTokenById(record.tokenId);
      if (latest && latest.tokenHash === record.tokenHash && latest.userId === record.userId
        && latest.revokedAt !== null) this.adjudicate(latest, Date.now());
    });
  }

  storeRefreshToken(
    tokenId: string,
    userId: string,
    tokenHash: string,
    expiresAt: number,
  ): void {
    this.hooks.mutation(() => this.stmts.insertRefreshToken.run(
      tokenId, userId, null, tokenHash, expiresAt, Date.now(),
    ));
  }

  storeRefreshTokenIfCurrent(
    tokenId: string,
    user: Pick<UserRecord, 'userId' | 'email' | 'role'>,
    tokenHash: string,
    expiresAt: number,
    createdAt: number,
    expectedAuthGeneration: number,
    sessionId: string | null = null,
  ): boolean {
    return this.hooks.mutation(() => this.stmts.insertRefreshTokenIfCurrent.run(
      tokenId,
      sessionId,
      tokenHash,
      expiresAt,
      createdAt,
      user.userId,
      user.email,
      user.role,
      expectedAuthGeneration,
    ).changes === 1);
  }

  getRefreshTokenById(tokenId: string): RefreshTokenRecord | null {
    this.hooks.assertCurrentProfile();
    const row = this.stmts.getRefreshTokenById.get(tokenId) as RefreshTokenRow | null;
    return row ? toRefreshTokenRecord(row) : null;
  }

  getRefreshTokenByHash(tokenHash: string): RefreshTokenRecord | null {
    this.hooks.assertCurrentProfile();
    const row = this.stmts.getRefreshTokenByHash.get(tokenHash) as RefreshTokenRow | null;
    return row ? toRefreshTokenRecord(row) : null;
  }

  revokeRefreshToken(tokenId: string): void {
    this.hooks.mutation(() => {
      const now = Date.now();
      const record = this.getRefreshTokenById(tokenId);
      this.stmts.revokeRefreshToken.run(now, tokenId);
      const revoker = this.hooks.getSessionRevoker();
      if (record?.sessionId && revoker) {
        this.invokeSessionRevoker(
          () => revoker.revoke(record.sessionId!, 'refresh-revoked', now),
          'single-session-revoker-async',
          '[auth] Session revocation callback must be synchronous.',
        );
      }
    });
  }

  revokeAllUserTokens(userId: string): void {
    this.hooks.mutation(() => this.invalidateAccount(userId, 'security-state-changed', Date.now()));
  }

  /** Bump and audit in the same writer transaction, including when no web parent exists. */
  private invalidateAccount(userId: string, reason: string, now: number): void {
    this.stmts.revokeAllUserTokens.run(now, userId);
    this.authGenerations.bump(userId);
    const revoker = this.hooks.getSessionRevoker();
    if (revoker) {
      const generation = this.authGenerations.get(userId);
      this.invokeSessionRevoker(
        () => revoker.revokeAllForUser(userId, reason, now, generation),
        'user-session-revoker-async',
        '[auth] User session revocation callback must be synchronous.',
      );
    }
  }

  getAuthGeneration(userId: string): number {
    this.hooks.assertCurrentProfile();
    return this.authGenerations.get(userId);
  }

  deleteExpiredTokens(): number {
    return this.hooks.mutation(() => {
      const now = Date.now();
      const result = this.stmts.deleteExpiredTokens.run(now, now);
      const revoker = this.hooks.getSessionRevoker();
      if (revoker?.deleteExpiredSessions) {
        this.invokeSessionRevoker(
          () => revoker.deleteExpiredSessions!(now),
          'session-cleanup-callback-async',
          '[auth] Session cleanup callback must be synchronous.',
        );
      }
      return result.changes;
    });
  }

  private invokeSessionRevoker<T>(
    callback: () => T,
    invariant: string,
    message: string,
  ): T {
    return invokeSynchronousAuthCallback(callback, {
      component: 'user-token-store',
      invariant,
      message,
      emitCode: this.hooks.emitCode,
    });
  }

  storeActionToken(params: {
    tokenId: string;
    userId: string;
    type: AuthActionTokenType;
    tokenHash: string;
    expiresAt: number;
    createdAt: number;
    createdBy?: string | null;
    metadata?: Record<string, unknown>;
  }): AuthActionTokenRecord {
    return this.hooks.mutation(() => {
      this.stmts.insertActionToken.run(
        params.tokenId,
        params.userId,
        params.type,
        params.tokenHash,
        params.expiresAt,
        params.createdAt,
        params.createdBy ?? null,
        JSON.stringify(params.metadata ?? {}),
      );
      return {
        tokenId: params.tokenId,
        userId: params.userId,
        type: params.type,
        tokenHash: params.tokenHash,
        expiresAt: params.expiresAt,
        consumedAt: null,
        createdAt: params.createdAt,
        createdBy: params.createdBy ?? null,
        metadata: params.metadata ?? {},
      };
    });
  }

  getActionTokenByHash(tokenHash: string): AuthActionTokenRecord | null {
    this.hooks.assertCurrentProfile();
    const row = this.stmts.getActionTokenByHash.get(tokenHash) as AuthActionTokenRow | null;
    return row ? toActionTokenRecord(row) : null;
  }

  consumeActionToken(tokenId: string): boolean {
    return this.hooks.mutation(() => (
      this.stmts.consumeActionToken.run(Date.now(), tokenId).changes > 0
    ));
  }

  deleteActionToken(tokenId: string): boolean {
    return this.hooks.mutation(() => this.stmts.deleteActionToken.run(tokenId).changes > 0);
  }

  countRecentActionTokens(params: {
    userId: string;
    type: AuthActionTokenType;
    createdAfter: number;
    now?: number;
  }): number {
    this.hooks.assertCurrentProfile();
    const row = this.stmts.countRecentActionTokens.get(
      params.userId,
      params.type,
      params.now ?? Date.now(),
      params.createdAfter,
    ) as CountRow;
    return row.count;
  }

  deleteExpiredActionTokens(): number {
    return this.hooks.mutation(() => {
      const now = Date.now();
      return this.stmts.deleteExpiredActionTokens.run(now, now).changes;
    });
  }

  private resolveFailedRotation(
    current: RefreshTokenRecord,
    now: number,
  ): RefreshTokenRotationResult {
    const latest = this.getRefreshTokenById(current.tokenId);
    if (latest?.tokenHash !== current.tokenHash || latest.sessionId !== current.sessionId) return 'invalid';
    if (latest.userId === current.userId && latest.revokedAt !== null) {
      this.adjudicate(latest, now);
      return 'replayed';
    }
    if (latest?.userId === current.userId) {
      this.stmts.revokeRefreshToken.run(now, current.tokenId);
    }
    return 'invalid';
  }

  /** Called only under the original writer transaction, with a re-read spent child. */
  private adjudicate(record: RefreshTokenRecord, now: number): void {
    if (record.expiresAt <= now || !this.stmts.recordReplay.run(record.tokenId, now).changes) return;
    const source = record.sessionId && this.stmts.findHead.get(record.sessionId, record.userId) as {
      status: string; revocation_reason: string | null; family_id: string | null;
      head_id: string | null; head_status: string | null;
    } | null;
    // Logout, reset, removal and an already contained breach have no live
    // successor. A new login is never considered a replacement for these.
    if (source && source.status !== 'active' && source.revocation_reason !== 'tenant-switched') return;
    if (source && source.head_id && source.head_status !== 'active') return;
    const target = source && (source.family_id ? source.head_id
      : source.status === 'active' ? record.sessionId : null);
    const revoker = this.hooks.getSessionRevoker();
    if (!target || !revoker || this.hooks.refreshReplayPolicy === 'account') {
      // A spent unbound legacy credential or a missing historical switch
      // link cannot safely identify a family. Escalate at most once per proof.
      this.invalidateRefreshReplay(record.userId, now);
      return;
    }
    this.stmts.revokeChildren.run(now, target, record.userId);
    this.invokeSessionRevoker(
      () => revoker.revoke(target, 'refresh-replay', now),
      'refresh-replay-revoker-async', '[auth] Refresh replay revocation must be synchronous.',
    );
  }

  private invalidateRefreshReplay(userId: string, now: number): void {
    const user = this.hooks.getUserById(userId);
    if (!user || user.passwordChangeRequired) return;
    this.invalidateAccount(userId, 'refresh-replay', now);
  }

  private insertRefresh(
    userId: string,
    sessionId: string | null,
    replacement: RefreshTokenReplacement,
  ): void {
    this.stmts.insertRefreshToken.run(
      replacement.tokenId,
      userId,
      sessionId,
      replacement.tokenHash,
      replacement.expiresAt,
      replacement.createdAt,
    );
  }
}

function toRefreshTokenRecord(row: RefreshTokenRow): RefreshTokenRecord {
  return {
    tokenId: row.token_id,
    userId: row.user_id,
    sessionId: row.session_id,
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  };
}

function toActionTokenRecord(row: AuthActionTokenRow): AuthActionTokenRecord {
  return {
    tokenId: row.token_id,
    userId: row.user_id,
    type: row.type,
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
    createdAt: row.created_at,
    createdBy: row.created_by,
    metadata: parseMetadata(row.metadata),
  };
}

function parseMetadata(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}
