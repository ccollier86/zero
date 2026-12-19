/** Coordinate one browser refresh attempt with its durable recovery journal. */
import type { BrowserAuthCoordinator, BrowserAuthCredentialRecord } from './auth-browser-coordination';
import { parseAuthRefreshResponse } from './auth-completion-parser';
import { browserRefreshKeyStore, signRefresh, type RefreshKeyStore } from './auth-refresh-proof';
import type { AuthSessionRecoveryRequest } from './auth-session-recovery-request';

/** The browser was offline before this credential was journaled or sent. */
export class BrowserRefreshDeferredOffline extends Error {}

function checkConnectivity(hasPendingAttempt: boolean): void {
  if (globalThis.navigator?.onLine !== false) return;
  if (hasPendingAttempt) throw new Error('Pending browser refresh is offline');
  throw new BrowserRefreshDeferredOffline();
}

const RECEIPT_WINDOW_MS = 120_000;
const post = (data: object): RequestInit => ({
  method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});

/** Runs only inside the credential lock. The caller owns scope transitions. */
export class AuthRefreshExchange {
  constructor(
    private readonly coordinator: BrowserAuthCoordinator,
    private readonly request: AuthSessionRecoveryRequest,
    private readonly assertCurrent: () => void,
    private readonly keys?: RefreshKeyStore,
  ) {}

  private check(record: BrowserAuthCredentialRecord): void {
    this.request.signal.throwIfAborted();
    this.assertCurrent();
    this.coordinator.assertCredential(record);
  }

  private get url(): string {
    return decodeURIComponent(this.coordinator.keys.namespace) + '/auth/refresh';
  }

  async renewPage(record: BrowserAuthCredentialRecord): Promise<boolean> {
    this.check(record);
    const response = await this.request.run(signal => {
      this.check(record);
      return fetch(this.url + '/page', {
        ...post({ refreshToken: record.refreshToken }), signal, cache: 'no-store',
      });
    });
    this.check(record);
    // A 409 means a *different* live ambient parent. Never clear it.
    if (response.status !== 200) return false;
    this.coordinator.finishPage(record);
    return true;
  }

  async rotate(
    initial: BrowserAuthCredentialRecord,
    explicit: boolean,
    onQuarantine: () => void,
  ) {
    this.check(initial);
    const keys = this.keys ?? browserRefreshKeyStore();
    let current = initial;
    let rebuiltUnsentAttempt = false;
    const namespace = this.coordinator.keys.namespace;
    for (;;) {
      const { pendingRefresh: pending, scopeId, revision } = current;
      if (!scopeId || pending && (pending.version !== 2 || !keys
        || !pending.predecessor || !pending.attemptId || !pending.keyId
        || pending.scopeId !== scopeId || pending.revision !== revision || pending.namespace !== namespace
        || !Number.isSafeInteger(pending.createdAt) || !Number.isSafeInteger(pending.sends)
        || pending.sends < 1 || !explicit && pending.sends >= 2)) return null;
      checkConnectivity(Boolean(pending));
      const predecessor = pending?.predecessor ?? current.refreshToken;
      if (!predecessor) return null;
      const target = keys ? new URL(this.url + '/v2').href : this.url;
      const draft = keys ? {
        version: 2 as const, namespace, scopeId, revision, predecessor,
        attemptId: pending?.attemptId ?? crypto.randomUUID(),
        createdAt: pending?.createdAt ?? Date.now(), sends: (pending?.sends ?? 0) + 1,
        keyId: pending?.keyId,
      } : undefined;
      const validTime = () => !draft || (Date.now() >= draft.createdAt
        && Date.now() - draft.createdAt < RECEIPT_WINDOW_MS);
      if (!validTime()) return null;
      const signed = draft && keys
        ? await this.request.run(signal => signRefresh(keys, draft, target, signal))
        : undefined;
      this.check(current);
      if (!validTime()) {
        // A suspended tab can wake with an expired draft. Only a draft that
        // never entered the journal is safe to discard and prepare again.
        if (pending || rebuiltUnsentAttempt) return null;
        rebuiltUnsentAttempt = true;
        continue;
      }
      // Signing may suspend while a phone is locking or switching networks.
      checkConnectivity(Boolean(pending));
      current = this.coordinator.quarantine(current, draft && signed
        ? { ...draft, keyId: signed.keyId } : { version: 1 });
      onQuarantine();
      const init = draft && signed ? {
        ...post({ refreshToken: predecessor, attemptId: draft.attemptId, proof: signed.proof }),
        credentials: 'omit' as const,
      } : post({ refreshToken: predecessor });
      let data;
      try {
        const recovered = await this.request.request(target, init, () => {
          this.check(current);
          if (!validTime()) throw new Error('Expired browser refresh attempt');
        });
        this.check(current);
        if (recovered.denied) {
          return { record: current, data: null };
        }
        if (!recovered.response.ok) throw new Error('Browser refresh unavailable');
        data = parseAuthRefreshResponse(recovered.body);
      } catch {
        this.check(current);
        // Count in durable storage so crashes, reloads and peers share a budget.
        if (draft?.sends === 1) continue;
        return null;
      }
      this.check(current);
      const record = this.coordinator.commitSession(data.refreshToken, scopeId, 'refresh', current);
      return { record, data };
    }
  }
}
