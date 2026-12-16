/** Versioned persistence over an app-provided OS secure-vault adapter. */

import { TransactionalSessionVault } from './transactional-vault';
import type { NativeSecureVault } from './adapter-types';
import { NativeAuthError } from './errors';
import type { NativePendingAuthorization, NativeStoredSession } from './oidc-types';

interface VaultEnvelope<T> {
  version: 1;
  value: T;
}

export class NativeVaultStore {
  private readonly sessionKey: string;
  private readonly pendingKey: string;

  readonly transactional?: TransactionalSessionVault;

  constructor(private readonly vault: NativeSecureVault, namespace: string, durableRefresh = false) {
    this.sessionKey = `${namespace}.session.v1`;
    if (durableRefresh) this.transactional = new TransactionalSessionVault(vault, this.sessionKey);
    this.pendingKey = `${namespace}.authorization.v1`;
  }

  async loadSession(): Promise<NativeStoredSession | null> {
    return (await this.sessionSnapshot()).session;
  }

  /** Preserve empty revisions too, so sign-out can fence an in-flight first sign-in. */
  async sessionSnapshot(): Promise<{ session: NativeStoredSession | null; revision?: string }> {
    if (!this.transactional) return { session: await this.read(this.sessionKey, isStoredSession) };
    const { revision, value } = await this.transactional.snapshot();
    const session = this.parse(value, isStoredSession);
    if (session) this.transactional.remember(session, revision);
    return { session, revision };
  }

  saveSession(
    value: NativeStoredSession, expected?: NativeStoredSession | string, signal?: AbortSignal,
  ): Promise<void> {
    if (this.transactional) return this.transactional.replace(expected, value, signal);
    return this.write(this.sessionKey, value);
  }

  clearSession(expected?: NativeStoredSession | string, signal?: AbortSignal): Promise<void> {
    if (this.transactional) return this.transactional.replace(expected, null, signal);
    return this.vault.delete(this.sessionKey);
  }

  loadPending(): Promise<NativePendingAuthorization | null> {
    return this.read(this.pendingKey, isPendingAuthorization);
  }

  savePending(value: NativePendingAuthorization): Promise<void> {
    return this.write(this.pendingKey, value);
  }

  clearPending(): Promise<void> {
    return this.vault.delete(this.pendingKey);
  }

  private async write<T>(key: string, value: T): Promise<void> {
    await this.vault.set(key, JSON.stringify({ version: 1, value } satisfies VaultEnvelope<T>));
  }

  private async read<T>(key: string, guard: (value: unknown) => value is T): Promise<T | null> {
    return this.parse(await this.vault.get(key), guard);
  }

  private parse<T>(raw: string | null, guard: (value: unknown) => value is T): T | null {
    if (raw === null) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<VaultEnvelope<unknown>>;
      if (parsed.version !== 1 || !guard(parsed.value)) throw new Error('invalid');
      return parsed.value;
    } catch {
      throw new NativeAuthError('Secure session data was invalid.', 'NATIVE_VAULT_DATA_INVALID');
    }
  }
}

function isStoredSession(value: unknown): value is NativeStoredSession {
  if (!isRecord(value) || !isRecord(value.identity)) return false;
  return strings(value, ['issuer', 'clientId', 'subject', 'refreshToken'])
    && strings(value.identity, ['iss', 'sub'])
    && typeof value.identity.exp === 'number'
    && typeof value.identity.iat === 'number'
    && (value.activeTenant === undefined || value.activeTenant === null
      || isTenantSummary(value.activeTenant))
    && (value.refreshRecovery === undefined || isRefreshRecovery(value.refreshRecovery));
}

function isRefreshRecovery(value: unknown): boolean {
  return isRecord(value)
    && typeof value.keyThumbprint === 'string'
    && /^[A-Za-z0-9_-]{43}$/.test(value.keyThumbprint)
    && (value.grantId === undefined || typeof value.grantId === 'string'
      && /^[A-Za-z0-9_-]{22}$/.test(value.grantId))
    && (value.attemptId === undefined || typeof value.attemptId === 'string'
      && /^[A-Za-z0-9_-]{22}$/.test(value.attemptId));
}

function isTenantSummary(value: unknown): boolean {
  return isRecord(value)
    && strings(value, ['tenantId', 'slug', 'name'])
    && (value.role === null || typeof value.role === 'string');
}

function isPendingAuthorization(value: unknown): value is NativePendingAuthorization {
  return isRecord(value)
    && strings(value, ['issuer', 'clientId', 'redirectUri', 'state', 'nonce', 'codeVerifier'])
    && typeof value.createdAt === 'number'
    && (value.enrollment === undefined || isRecord(value.enrollment)
      && typeof value.enrollment.revision === 'string' && isRefreshRecovery(value.enrollment.binding));
}

function strings(value: Record<string, unknown>, fields: string[]): boolean {
  return fields.every((field) => typeof value[field] === 'string' && value[field] !== '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
