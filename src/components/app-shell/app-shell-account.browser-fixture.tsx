/** The real SDK owner with a synthetic Guardian scope, catalog, projections and delayed writes. */
import { ClientProvider } from '../../frontend/client/client-context';
import { GuardianPresenceClient } from '../../frontend/client/guardian-presence-client';
import { readAuthorizationScopeBoundaryKey } from '../../frontend/client/authorization-scope-hooks';
import { completionUser } from '../../frontend/client/auth-user-profile-completion.test-fixtures';
import type { AuthClient } from '../../frontend/client/auth-client';
import type { Client } from '../../frontend/client/sdk';
import type { AuthPresenceCapabilities, AuthPresenceIntent, UpdateAuthPresenceIntentInput } from '../../auth/auth-presence-types';
import { AppShell } from './app-shell';

function start(scenario: string) {
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const subscribe = (callback: () => void) => { listeners.add(callback); return () => listeners.delete(callback); };
  const enabled = scenario !== 'account-disabled', writable = enabled && scenario !== 'account-readonly';
  let user = completionUser(), starts = 0, reads = 0, actions = 0, observed = 'idle', freshUntil = Date.now() + 45_000;
  let intent: AuthPresenceIntent = { status: 'busy', expiresAt: null, revision: 7 };
  const auth = { get user() { return user; }, isAuthenticated: true, isRestoring: false, isLoading: false,
    sessionTransition: { phase: 'idle', revision: 0 }, authorizationScopeKey: 'session',
    authorizationState: { status: 'ready' }, subscribe, subscribeAuthorization: subscribe } as unknown as AuthClient;
  const capabilities = (): AuthPresenceCapabilities => ({
    enabled, canSetIntent: writable, canReportActivity: writable, state: enabled ? 'ready' : 'disabled',
    topology: 'single-owner', heartbeatIntervalMs: 15_000, idleAfterMs: 300_000, awayAfterMs: 600_000,
    serverTime: Date.now(), ownerLeaseDurationMs: 60_000,
    statuses: [
      { key: 'available', label: 'Available', tone: 'success', icon: 'circle-check', selectable: true },
      { key: 'idle', label: 'Idle', tone: 'warning', icon: 'clock', selectable: false },
      { key: 'busy', label: 'Busy', tone: 'destructive', icon: 'pause', selectable: true },
      { key: 'offline', label: 'Offline', tone: 'muted', selectable: false },
      { key: 'focus', label: 'Focus time', tone: 'primary', icon: 'moon', selectable: true },
    ],
  });
  const snapshot = () => Response.json({ capabilities: capabilities(), intent, observation: null });
  const calls: { input: UpdateAuthPresenceIntentInput; signal?: AbortSignal | null; resolve(value: Response): void }[] = [];
  const presence = new GuardianPresenceClient({
    enabled: true, subscribeBoundary: subscribe,
    readBoundary: () => ({ key: readAuthorizationScopeBoundaryKey(auth), ready: true, connected: true,
      scopeKind: 'application', scopeId: 'app' }),
    readRows: () => ({ rows: { own: { user_id: user.userId, status_key: observed, connected: 1, revision: 1,
      scope_kind: 'application', scope_id: 'app', owner_epoch: 1, updated_at: Date.now() } },
      owner: { owner_epoch: 1, owner_key: 'primary', retired: 0, fresh_until: freshUntil } }),
    authenticatedFetch: async (path, init) => {
      if (path.endsWith('/config')) return Response.json(capabilities());
      if (init?.method === 'PATCH') return new Promise(resolve => calls.push({
        input: JSON.parse(String(init.body)), signal: init.signal, resolve,
      }));
      reads++;
      if (scenario === 'account-expiry' && reads === 1) intent = { ...intent, expiresAt: Date.now() + 1300 };
      if (intent.expiresAt !== null && intent.expiresAt <= Date.now()) intent = { ...intent, status: 'available', expiresAt: null };
      return snapshot();
    },
    sendTransient: () => true, reportFailure: () => {},
    activityEnvironment: { target: new EventTarget(), visibility: new EventTarget(), isVisible: () => true, now: Date.now,
      schedule(callback, delay) { starts++; return setInterval(callback, delay); }, cancel(timer) { clearInterval(timer); } },
  });
  const harness = {
    calls, reads: () => reads, starts: () => starts, actions: () => actions,
    resolve(index: number) {
      const call = calls[index]!;
      intent = { status: call.input.status, revision: call.input.expectedRevision + 1, expiresAt: null };
      call.resolve(snapshot());
    },
    reject(index: number) { calls[index]!.resolve(Response.json({ error: 'RAW_RESPONSE' }, { status: 409 })); },
    publish() { observed = intent.status; notify(); },
    expire() { freshUntil = Date.now() + 150; notify(); },
    replace() { user = completionUser('user-b'); notify(); },
    dispose() { presence.dispose(); },
  };
  window.__shellAccount = harness;
  const client = { auth, presence, get user() { return user; }, isAuthenticated: true } as unknown as Client;
  const custom = scenario === 'account-custom';
  presence.activate();
  return { client, custom, action: () => { actions++; } };
}

declare global {
  interface Window { __shellAccount: {
    calls: { input: UpdateAuthPresenceIntentInput; signal?: AbortSignal | null }[];
    reads(): number; starts(): number; actions(): number; resolve(index: number): void; reject(index: number): void;
    publish(): void; expire(): void; replace(): void; dispose(): void;
  } }
}

export function accountFixture(scenario: string) {
  const { client, custom, action } = start(scenario);
  return <ClientProvider client={client}>
    <AppShell defaultSidebarOpen={false} user={{ name: 'Synthetic User', email: 'reader@example.test',
      userId: custom ? undefined : scenario === 'account-mismatch' ? 'user-b' : 'user-a', onLogout: action }}
      userMenu={custom ? [{ label: 'Custom action', onSelect: action }] : undefined}>
      <div>Isolated AppShell fixture</div>
    </AppShell>
  </ClientProvider>;
}
