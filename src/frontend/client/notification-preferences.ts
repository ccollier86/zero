'use client';
/** Use the existing per-user StateClient when present. Without it keep device settings separate by tenant and account. */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { readAuthorizationScopeBoundaryKey, type AuthorizationScopeBoundary } from './authorization-scope-hooks';
import type { InternalClient } from './sdk';
import { parseSoundPreferences, type NotificationSoundPreferences } from './notification-sound-policy';

const empty: NotificationSoundPreferences = {};
const none = () => undefined;
const pending = Symbol('awaiting user state');
function devicePreferences(key: string) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw && raw.length <= 65536 ? parseSoundPreferences(JSON.parse(raw)) : empty;
  } catch { return empty; }
}
export function useSoundPreferences(client: InternalClient | null, boundary: AuthorizationScopeBoundary, enabled: boolean) {
  const userId = client?.auth?.user?.userId, tenant = client?.auth?.activeTenant?.tenantId ?? null;
  const available = enabled && boundary.ready;
  const state = available && userId ? client?.state : null;
  const key = 'preferences.zero.alerts.v1.' + JSON.stringify([tenant]);
  const device = available && !state ? userId ? key + '.' + JSON.stringify(userId) : 'session.' + boundary.key : null;
  const [local, setLocal] = useState<{ key: string; settings: NotificationSoundPreferences; temporary?: boolean }>();
  useLayoutEffect(() => {
    if (!device) { setLocal(undefined); return; }
    if (!userId) { setLocal({ key: device, settings: empty, temporary: true }); return; }
    const refresh = () => setLocal({ key: device, settings: devicePreferences(device) });
    const changed = (event: StorageEvent) => { if (!event.key || event.key === device) refresh(); };
    refresh();
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [device, userId, boundary.key]);
  const remote = useSyncExternalStore(
    useCallback(listener => state?.subscribe(key, listener) ?? none, [state, key, boundary.key]),
    () => state && !state.ready ? pending : state?.get(key), none,
  );
  const settings = useMemo(() => state ? parseSoundPreferences(remote) : local?.key === device ? local.settings : empty,
    [state, remote, local, device]);
  const ready = available && (state ? remote !== pending : local?.key === device);
  const latest = useRef(settings);
  latest.current = settings;
  const update = useCallback((patch: NotificationSoundPreferences) => {
    if (!ready || !client || boundary.key !== readAuthorizationScopeBoundaryKey(client.auth, client._authorizationDataBoundary?.revision ?? 0)) return;
    const next = parseSoundPreferences({ ...latest.current, ...patch });
    latest.current = next;
    if (state) { if (state.ready) state.set(key, next); return; }
    if (!device) return;
    if (!userId) { setLocal({ key: device, settings: next, temporary: true }); return; }
    try {
      window.localStorage.setItem(device, JSON.stringify(next));
      setLocal({ key: device, settings: next });
    } catch { setLocal({ key: device, settings: next, temporary: true }); }
  }, [ready, client, boundary.key, key, state, device, userId]);
  return { ready, settings, update, storage: state ? 'account' as const : local?.temporary ? 'session' as const : 'device' as const };
}
