/** Internal browser/page token-family lifecycle owned behind TokenService. */

import type { UserStore } from './user-store';
import { verifyWebRefresh, type WebRefreshProofOfPossession, type WebRefreshRecovery, type WebRefreshRequest } from './web-refresh-recovery';
import type { AuthTokenCodec, PageSessionClaims } from './auth-token-codec';
import type { AuthSessionService } from './auth-session-service';
import type {
  AuthSessionRecord,
  ResolvedWebSessionAuthority,
  WebSessionIssueOptions,
} from './auth-session-types';
import type { AuthAuditRequestContext } from './auth-audit-types';
import { canUserReceiveAuthTokens as canUserReceiveTokens } from './auth-user-eligibility';
import { invokeSynchronousAuthCallback } from './auth-synchronous-callback';
import { hashToken } from '../tokens/token-utils';
import {
  AuthError,
  type AuthContext,
  type RefreshTokenRecord,
  type TokenPair,
  type TokenServiceConfig,
  type UserRecord,
} from './types';
import type { TenantKind } from './tenancy/tenancy-types';
import { createAuthStateInvariantError } from './auth-observability';
import { captureAuthAuditRequestContext } from './auth-audit-service';

export interface WebSessionRefreshProof {
  user: UserRecord;
  authGeneration: number;
  record: RefreshTokenRecord;
  session: AuthSessionRecord;
  tenantKind: TenantKind | null;
  tenantRole: string | null;
}

export interface PageSessionTokenResult {
  token: string;
  expiresAt: number;
}

export interface AuthWebSessionTokenServiceOptions {
  recovery(): WebRefreshRecovery;
  /** Reserve a fair turn before the narrow synchronous persistence callback. */
  runCommit<T>(operation: () => T): Promise<T>;
  readonly codec: AuthTokenCodec;
  readonly authSessionService: AuthSessionService;
  readonly refreshTokenTTLMs: number;
  readonly emitCode: TokenServiceConfig['emitCode'];
  getUserStore(): UserStore | null;
  assertCurrentProfile(): void;
  assertFullSessionAdmission?(userId: string): void;
  signAccessToken(
    user: Pick<UserRecord, 'userId' | 'email' | 'role'>,
    expectedAuthGeneration: number,
    session: AuthSessionRecord,
  ): Promise<string>;
  withAuthorizationRevision(context: AuthContext): AuthContext;
  /** Preserve TokenService's public proof-resolution instrumentation seam. */
  resolveWebRefreshProof(rawToken: string): WebSessionRefreshProof | null;
}

/**
 * Coordinates durable browser refresh families and their page-cookie view.
 * All credential storage remains in UserStore/AuthSessionService transactions;
 * this class only owns the lifecycle orchestration formerly in TokenService.
 */
export class AuthWebSessionTokenService {
  constructor(private readonly options: AuthWebSessionTokenServiceOptions) {}

  async issuePageSessionToken(
    rawRefreshToken: string,
  ): Promise<PageSessionTokenResult | null> {
    this.options.assertCurrentProfile();
    const userStore = this.options.getUserStore();
    if (!userStore || !rawRefreshToken) return null;

    const record = userStore.getRefreshTokenByHash(hashToken(rawRefreshToken));
    if (!record || record.revokedAt !== null || record.expiresAt <= Date.now()) {
      return null;
    }

    const user = userStore.getUserById(record.userId);
    if (!user || !canUserReceiveTokens(user)) return null;
    const authGeneration = userStore.getAuthGeneration(user.userId);
    const parent = this.resolveOrAdoptRefreshParent(record);
    if (!parent) return null;
    const { session } = parent;
    const expiresAt = Math.min(record.expiresAt, session.expiresAt);
    const token = await this.options.codec.signPageSessionToken({
      sessionId: session.sessionId,
      sessionGeneration: session.generation,
      userId: user.userId,
      authGeneration,
      expiresAtSeconds: Math.floor(expiresAt / 1_000),
    });
    this.options.assertCurrentProfile();
    const current = userStore.getRefreshTokenById(record.tokenId);
    if (!current
      || current.userId !== user.userId
      || current.revokedAt !== null
      || current.expiresAt <= Date.now()
      || userStore.getAuthGeneration(user.userId) !== authGeneration) return null;
    const currentParent = this.resolveOrAdoptRefreshParent(current);
    if (!currentParent
      || currentParent.session.sessionId !== session.sessionId
      || currentParent.session.generation !== session.generation) return null;
    return { token, expiresAt };
  }

  async resolvePageSessionToken(token: string): Promise<AuthContext | null> {
    this.options.assertCurrentProfile();
    const claims = await this.verifyPageSessionProof(token);
    this.options.assertCurrentProfile();
    const proof = claims ? this.resolvePageSessionProof(claims) : null;
    return proof ? this.options.withAuthorizationRevision(this.toWebAuthContext(
      proof.user,
      proof.parent.session,
      proof.parent.tenantRole,
      proof.parent.tenantKind,
      proof.authGeneration,
    )) : null;
  }

  async revokePageSessionToken(
    token: string,
    auditRequest?: AuthAuditRequestContext,
  ): Promise<boolean> {
    const capturedAuditRequest = captureAuthAuditRequestContext(auditRequest);
    this.options.assertCurrentProfile();
    const claims = await this.verifyPageSessionProof(token);
    this.options.assertCurrentProfile();
    const userStore = this.options.getUserStore();
    if (!claims || !userStore) return false;
    return this.options.runCommit(() => {
      const proof = this.resolvePageSessionProof(claims);
      if (!proof) return false;
      this.options.authSessionService.revoke(
        proof.parent.session.sessionId,
        'page-session-replaced',
        Date.now(),
        { provenance: 'authenticated-request', request: capturedAuditRequest },
      );
      if (proof.legacyRecord) userStore.revokeRefreshToken(proof.legacyRecord.tokenId);
      return true;
    });
  }

  async issueTokenPair(
    user: UserRecord,
    options: WebSessionIssueOptions = {},
  ): Promise<TokenPair> {
    const tokens = await this.issueTokenPairInternal(user, options);
    this.options.assertCurrentProfile();
    if (!tokens) {
      throw new AuthError(
        'Authentication state changed; sign in again',
        'AUTH_STATE_CHANGED',
        409,
      );
    }
    return tokens;
  }

  async issueTokenPairAfterAdmission(
    user: UserRecord,
    options: WebSessionIssueOptions,
    admit: () => boolean,
  ): Promise<TokenPair | null> {
    const tokens = await this.issueTokenPairInternal(user, options, admit);
    this.options.assertCurrentProfile();
    return tokens;
  }

  async rotateWebRefreshRequest(request: WebRefreshRequest, endpoint: string): Promise<TokenPair | null> {
    const input = { ...request };
    // Reject unknown credentials by indexed lookup before importing a public key.
    if (!this.requireUserStore().getRefreshTokenByHash(hashToken(input.refreshToken))) return null;
    const proof = await verifyWebRefresh(input, endpoint);
    return proof ? this.rotateRefreshToken(input.refreshToken, proof) : null;
  }

  private recoverWebRefresh(raw: string, record: RefreshTokenRecord, proof: WebRefreshProofOfPossession): TokenPair | null {
    const recovery = this.options.recovery();
    const users = this.requireUserStore();
    const receipt = recovery.lookup(record.tokenId);
    const now = Date.now();
    // Once the bounded contract ends, ordinary replay rules apply whether
    // or not unrelated traffic has already swept the expired receipt.
    if (!receipt || receipt.binding !== proof.binding || receipt.expires_at <= now) {
      users.rejectSpentRefresh(record);
      return null;
    }
    if (!record.sessionId || record.expiresAt <= now) return null;
    const successor = users.getRefreshTokenById(receipt.successor_id);
    if (!successor || successor.sessionId !== record.sessionId || successor.userId !== record.userId
      || successor.revokedAt !== null || successor.expiresAt <= now
      || users.getAuthGeneration(record.userId) !== receipt.auth_generation) return null;
    const user = users.getUserById(record.userId);
    if (!user || !canUserReceiveTokens(user) || !this.options.authSessionService.resolveWebSessionAuthority({
      userId: record.userId, sessionId: record.sessionId, generation: receipt.session_generation,
    })) return null;
    this.options.assertFullSessionAdmission?.(record.userId);
    if (!recovery.claimOnce(proof, now)) return null;
    const pair = recovery.open(raw, record, receipt);
    return hashToken(pair.refreshToken) === successor.tokenHash ? pair : null;
  }

  async rotateRefreshToken(rawToken: string, proof?: WebRefreshProofOfPossession): Promise<TokenPair | null> {
    this.options.assertCurrentProfile();
    const userStore = this.requireUserStore();
    const record = userStore.getRefreshTokenByHash(hashToken(rawToken));
    if (!record) return null;

    // A consumed token is a replay. Forced-password families were already
    // invalidated, and UserStore avoids a redundant generation bump there.
    if (record.revokedAt !== null) {
      if (proof) return this.options.runCommit(() => userStore.transaction(() =>
        this.recoverWebRefresh(rawToken, record, proof)));
      await this.options.runCommit(() => userStore.rejectSpentRefresh(record));
      return null;
    }
    if (record.expiresAt < Date.now()) return null;

    // Sign before consuming the old token. The atomic rotation invalidates a
    // losing concurrent candidate before that response can remain usable.
    const resolvedUser = userStore.getUserById(record.userId);
    if (!resolvedUser) return null;
    const user = captureWebSessionUser(resolvedUser);
    assertUserCanReceiveTokens(user);
    const authGeneration = userStore.getAuthGeneration(user.userId);
    const parent = this.resolveOrAdoptRefreshParent(record);
    if (!parent) return null;
    const currentRecord = parent.record;
    const { session } = parent;
    const accessToken = await this.options.signAccessToken(
      user,
      authGeneration,
      session,
    );
    const refreshToken = crypto.randomUUID();
    const createdAt = Date.now();
    const expiresAt = createdAt + this.options.refreshTokenTTLMs;
    const tokenId = crypto.randomUUID();
    const pair = { accessToken, refreshToken };
    const receipt = proof && this.options.recovery().seal(rawToken, currentRecord, proof,
      session, authGeneration, tokenId, pair);
    const rotate = () => this.options.authSessionService.withActiveWebSession(
      {
        sessionId: session.sessionId,
        userId: user.userId,
        generation: session.generation,
      },
      expiresAt,
      () => {
        this.options.assertFullSessionAdmission?.(user.userId);
        const value = this.requireUserStore().rotateRefreshTokenAtomically(currentRecord, {
          tokenId,
          tokenHash: hashToken(refreshToken),
          expiresAt,
          createdAt,
        }, authGeneration, Date.now());
        this.options.assertFullSessionAdmission?.(user.userId);
        return value;
      },
    );
    if (!proof || !receipt) {
      const rotated = await this.options.runCommit(rotate);
      return rotated?.value === 'rotated' ? pair : null;
    }
    return this.options.runCommit(() => userStore.transaction(() => {
      // A peer can win while signing. Resolve its exact receipt before
      // entering the ordinary transactional-loser replay path.
      const latest = userStore.getRefreshTokenById(currentRecord.tokenId);
      if (!latest || latest.tokenHash !== currentRecord.tokenHash
        || latest.sessionId !== session.sessionId || latest.userId !== user.userId) return null;
      if (latest.revokedAt !== null) return this.recoverWebRefresh(rawToken, latest, proof);
      const now = Date.now();
      const recovery = this.options.recovery();
      if (receipt.expires_at <= now || !recovery.claimOnce(proof, now)) return null;
      if (rotate()?.value !== 'rotated') return null;
      recovery.persist(receipt);
      return pair;
    }));
  }

  resolveWebRefreshProof(rawToken: string, purpose: 'presented' | 'issued' = 'presented'): WebSessionRefreshProof | null {
    this.options.assertCurrentProfile();
    const userStore = this.options.getUserStore();
    if (!userStore || !rawToken) return null;
    const record = userStore.getRefreshTokenByHash(hashToken(rawToken));
    if (!record || (purpose === 'issued' && !record.sessionId)) return null;
    if (record.revokedAt !== null) {
      if (purpose === 'presented') userStore.rejectSpentRefresh(record);
      return null;
    }
    if (record.expiresAt <= Date.now()) return null;
    const user = userStore.getUserById(record.userId);
    if (!user || !canUserReceiveTokens(user)) return null;
    const authGeneration = userStore.getAuthGeneration(user.userId);
    const parent = this.resolveOrAdoptRefreshParent(record);
    return parent ? { user, authGeneration, ...parent } : null;
  }

  resolveWebRefreshAuthContext(rawToken: string): AuthContext | null {
    const proof = this.options.resolveWebRefreshProof(rawToken);
    if (!proof) return null;
    return this.options.withAuthorizationRevision(this.toWebAuthContext(
      proof.user,
      proof.session,
      proof.tenantRole,
      proof.tenantKind,
      proof.authGeneration,
    ));
  }

  async replaceWebSession(
    rawToken: string,
    binding: NonNullable<WebSessionIssueOptions['binding']>,
    admit: () => boolean = () => true,
    onReplaced?: (input: {
      user: UserRecord;
      previous: AuthSessionRecord;
      replacement: AuthSessionRecord;
    }) => void,
  ): Promise<{ user: UserRecord; tokens: TokenPair } | null> {
    this.options.assertCurrentProfile();
    const userStore = this.requireUserStore();
    const initial = userStore.getRefreshTokenByHash(hashToken(rawToken));
    if (!initial) return null;
    if (initial.revokedAt !== null) {
      await this.options.runCommit(() => userStore.rejectSpentRefresh(initial));
      return null;
    }
    if (initial.expiresAt <= Date.now()) return null;

    const proof = this.options.resolveWebRefreshProof(rawToken);
    if (!proof) return null;
    const user = captureWebSessionUser(proof.user);
    const { record: current, session: previous } = proof;
    const authGeneration = proof.authGeneration;
    const createdAt = Date.now();
    const expiresAt = createdAt + this.options.refreshTokenTTLMs;
    const replacement = this.options.authSessionService.prepareWebSession({
      userId: user.userId,
      binding,
      expiresAt,
      authenticatedAt: previous.authenticatedAt,
      mfaVerifiedAt: previous.mfaVerifiedAt,
    });
    const accessToken = await this.options.signAccessToken(
      user,
      authGeneration,
      replacement,
    );
    const refreshToken = crypto.randomUUID();
    const rotated = await this.options.runCommit(() => this.requireUserStore().replaceRefreshSessionAtomically(
      current,
      {
        tokenId: crypto.randomUUID(),
        tokenHash: hashToken(refreshToken),
        expiresAt,
        createdAt,
      },
      replacement.sessionId,
      authGeneration,
      () => {
        this.options.assertFullSessionAdmission?.(user.userId);
        const admitted = invokeSynchronousAuthCallback(admit, {
          component: 'token-service',
          invariant: 'web-session-replacement-admission-async',
          message: '[auth] Web session replacement admission must be synchronous.',
          emitCode: this.options.emitCode,
        });
        if (!admitted || !this.options.authSessionService.replacePreparedWebSession(
          previous,
          replacement,
        )) return false;
        if (onReplaced) {
          invokeSynchronousAuthCallback(
            () => onReplaced({
              user: cloneWebSessionUser(user),
              previous,
              replacement,
            }),
            {
              component: 'token-service',
              invariant: 'web-session-replaced-callback-async',
              message: '[auth] Web session replacement callback must be synchronous.',
              emitCode: this.options.emitCode,
            },
          );
        }
        this.options.assertFullSessionAdmission?.(user.userId);
        return true;
      },
      Date.now(),
    ));
    return rotated === 'rotated'
      ? {
          user: cloneWebSessionUser(user),
          tokens: { accessToken, refreshToken },
        }
      : null;
  }

  revokeRefreshTokenByRaw(
    rawToken: string,
    auditRequest?: AuthAuditRequestContext,
  ): boolean {
    const capturedAuditRequest = captureAuthAuditRequestContext(auditRequest);
    this.options.assertCurrentProfile();
    const userStore = this.options.getUserStore();
    if (!userStore) return false;

    const record = userStore.getRefreshTokenByHash(hashToken(rawToken));
    if (!record) return false;
    if (record.sessionId) {
      this.options.authSessionService.revoke(
        record.sessionId,
        'logout',
        Date.now(),
        { provenance: 'authenticated-request', request: capturedAuditRequest },
      );
    }
    userStore.revokeRefreshToken(record.tokenId);
    return true;
  }

  toWebAuthContext(
    user: UserRecord,
    session: AuthSessionRecord,
    tenantRole: string | null,
    tenantKind: TenantKind | null,
    authGeneration: number,
  ): AuthContext {
    return {
      userId: user.userId,
      email: user.email,
      role: user.role,
      authGeneration,
      sessionKind: 'web',
      sessionId: session.sessionId,
      ...(session.mfaVerifiedAt !== null
        ? { mfaVerifiedAt: session.mfaVerifiedAt }
        : {}),
      sessionGeneration: session.generation,
      sessionScopeKind: session.scopeKind,
      sessionScopeId: session.scopeId,
      ...(session.scopeKind === 'tenant' ? {
        tenantId: session.tenantId!,
        membershipId: session.membershipId!,
        tenantKind: tenantKind!,
        tenantRole,
        tenantAuthorizationGeneration: session.tenantAuthorizationGeneration!,
        membershipAuthorizationGeneration:
          session.membershipAuthorizationGeneration!,
      } : {}),
    };
  }

  private async issueTokenPairInternal(
    user: UserRecord,
    options: WebSessionIssueOptions,
    admit?: () => boolean,
  ): Promise<TokenPair | null> {
    const capturedUser = captureWebSessionUser(user);
    const expectedAuthGeneration = options.expectedAuthGeneration;
    this.options.assertCurrentProfile();
    const userStore = this.requireUserStore();
    assertUserCanReceiveTokens(capturedUser);
    this.options.assertFullSessionAdmission?.(capturedUser.userId);

    const authGeneration = expectedAuthGeneration
      ?? userStore.getAuthGeneration(capturedUser.userId);
    const createdAt = Date.now();
    const expiresAt = createdAt + this.options.refreshTokenTTLMs;
    const session = this.options.authSessionService.prepareWebSession({
      userId: capturedUser.userId,
      expiresAt,
      binding: options.binding,
      mfaVerifiedAt: options.mfaVerifiedAt,
    });
    const accessToken = await this.options.signAccessToken(
      capturedUser,
      authGeneration,
      session,
    );
    const refreshToken = crypto.randomUUID();
    const refreshHash = hashToken(refreshToken);
    const tokenId = crypto.randomUUID();
    const stored = await this.options.runCommit(() => this.options.authSessionService.persistPreparedWebSession(
      session,
      () => {
        const accepted = this.requireUserStore().storeRefreshTokenIfCurrent(
          tokenId, capturedUser, refreshHash, expiresAt, createdAt, authGeneration, session.sessionId,
        );
        this.options.assertFullSessionAdmission?.(capturedUser.userId);
        return accepted;
      },
      () => {
        this.options.assertFullSessionAdmission?.(capturedUser.userId);
        return admit ? invokeSynchronousAuthCallback(admit, {
          component: 'token-service',
          invariant: 'web-session-issuance-admission-async',
          message: '[auth] Web session issuance admission must be synchronous.',
          emitCode: this.options.emitCode,
        }) : true;
      },
    ));
    if (!stored) return null;
    return { accessToken, refreshToken };
  }

  /** Cryptographic work yields; all durable admission is re-read afterwards. */
  private async verifyPageSessionProof(token: string): Promise<PageSessionClaims | null> {
    if (!this.options.getUserStore() || !token) return null;
    try {
      return await this.options.codec.verifyPageSessionToken(token);
    } catch {
      return null;
    }
  }

  /** Never infer a parent from a consumed legacy refresh credential. */
  private resolvePageSessionProof(claims: PageSessionClaims): {
    user: UserRecord;
    authGeneration: number;
    parent: ResolvedWebSessionAuthority;
    legacyRecord?: RefreshTokenRecord;
  } | null {
    const userStore = this.options.getUserStore();
    if (!userStore) return null;
    const user = userStore.getUserById(claims.userId);
    if (!user || !canUserReceiveTokens(user)) return null;
    const authGeneration = userStore.getAuthGeneration(user.userId);
    if (claims.authGeneration !== null && claims.authGeneration !== authGeneration) return null;
    if (claims.version === 2) {
      const parent = this.options.authSessionService.resolveWebSessionAuthority({
        sessionId: claims.sessionId, userId: claims.userId, generation: claims.sessionGeneration,
      });
      return parent ? { user, authGeneration, parent } : null;
    }
    const record = userStore.getRefreshTokenById(claims.tokenId);
    if (!record || record.userId !== claims.userId
      || record.revokedAt !== null || record.expiresAt <= Date.now()) return null;
    // Missing legacy generation is safe only while this exact child is live;
    // security transitions retire it. Normal rotation does not make it valid.
    const parent = this.resolveOrAdoptRefreshParent(record);
    return parent ? { user, authGeneration, parent, legacyRecord: record } : null;
  }

  private resolveOrAdoptRefreshParent(record: RefreshTokenRecord): {
    record: RefreshTokenRecord;
    session: AuthSessionRecord;
    tenantKind: TenantKind | null;
    tenantRole: string | null;
  } | null {
    const userStore = this.options.getUserStore();
    if (!userStore) return null;
    let current = record;
    if (!current.sessionId) {
      const adopted = this.options.authSessionService.adoptLegacySingleRefresh({
        tokenId: current.tokenId,
        userId: current.userId,
        createdAt: current.createdAt,
        expiresAt: current.expiresAt,
      });
      if (adopted) {
        current = { ...current, sessionId: adopted.sessionId };
      } else {
        current = userStore.getRefreshTokenById(current.tokenId) ?? current;
      }
    }
    if (!current.sessionId) return null;
    const authority = this.options.authSessionService.resolveWebSessionAuthority({
      sessionId: current.sessionId,
      userId: current.userId,
    });
    return authority ? { record: current, ...authority } : null;
  }

  private requireUserStore(): UserStore {
    const store = this.options.getUserStore();
    if (!store) {
      throw createAuthStateInvariantError(this.options.emitCode, {
        component: 'auth-web-session-token-service',
        invariant: 'user-store-unavailable',
        message: '[auth] Browser token persistence is unavailable.',
      });
    }
    return store;
  }
}

function assertUserCanReceiveTokens(user: UserRecord): void {
  if (user.status === 'suspended') {
    throw new AuthError('Account is suspended', 'ACCOUNT_SUSPENDED', 403);
  }
  if (user.passwordChangeRequired) {
    throw new AuthError('Password change required', 'PASSWORD_CHANGE_REQUIRED', 403);
  }
  if (user.emailVerificationRequired && !user.emailVerifiedAt) {
    throw new AuthError('Email verification required', 'EMAIL_VERIFICATION_REQUIRED', 403);
  }
}

/** Detach the complete identity projection before token signing yields. */
function captureWebSessionUser(user: UserRecord): UserRecord {
  const captured = cloneWebSessionUser(user);
  Object.freeze(captured.properties);
  return Object.freeze(captured);
}

/** Preserve the public mutable record contract without sharing internal state. */
function cloneWebSessionUser(user: UserRecord): UserRecord {
  return {
    userId: user.userId,
    username: user.username,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    status: user.status,
    passwordChangeRequired: user.passwordChangeRequired,
    emailVerifiedAt: user.emailVerifiedAt,
    emailVerificationRequired: user.emailVerificationRequired,
    mfaRequired: user.mfaRequired,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    properties: { ...user.properties },
  };
}
