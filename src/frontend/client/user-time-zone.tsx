'use client';

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { nextCivilDay, resolveProfileTimeZone, validTimeZone } from '../../time/zone';
import { useAuthConfig } from './auth-hooks';
import { useUserProfile } from './user-profile-hooks';
import { userProfilePolicyKey } from './user-profile-policy';
import { subscribeProfileUpdates } from './profile-zone-signal';
export { subscribeProfileUpdates } from './profile-zone-signal';

const Context = createContext<string | null>(null);
const noop = () => () => {};
const utc = () => 'UTC';
const device = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const listen = (wake: () => void) => {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || typeof document === 'undefined') return () => {};
  window.addEventListener('focus', wake);
  window.addEventListener('pageshow', wake);
  document.addEventListener('visibilitychange', wake);
  return () => {
    window.removeEventListener('focus', wake);
    window.removeEventListener('pageshow', wake);
    document.removeEventListener('visibilitychange', wake);
  };
};

/** Effective viewer zone. Outside AppProvider, follow the device after hydration. */
export function useUserTimeZone(): string {
  const context = useContext(Context);
  const fallback = useSyncExternalStore(context ? noop : listen, context ? utc : device, utc);
  return context ?? fallback;
}

/** Explicit app or subtree display override, also usable during server rendering. */
export function TimeZoneProvider({ timeZone, children }: { timeZone?: string; children: ReactNode }) {
  const inherited = useUserTimeZone();
  return <Context.Provider value={validTimeZone(timeZone) ?? inherited}>{children}</Context.Provider>;
}

export function GuardianTimeZoneProvider({ timeZone, children }: { timeZone?: string; children: ReactNode }) {
  const config = useAuthConfig();
  const policy = config.status === 'ready' ? config.config?.userProfile : undefined;
  const enabled = policy?.state === 'ready' && policy.regional.enabled && policy.regional.fields.includes('timeZone');
  const override = useMemo(() => validTimeZone(timeZone), [timeZone]);
  const profile = useUserProfile({ enabled: Boolean(enabled && !override), capabilityKey: userProfilePolicyKey(policy) });
  useEffect(() => {
    if (!enabled || override) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(profile.refresh, 20); };
    const unsubscribe = subscribeProfileUpdates(refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      clearTimeout(timer);
      unsubscribe();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [enabled, override, profile.refresh]);
  const fallback = useUserTimeZone();
  const snapshot = enabled && !profile.error ? profile.snapshot : null;
  const appDefault = enabled ? policy.regional.defaults.timeZone : undefined;
  const effective = useMemo(() => resolveProfileTimeZone(snapshot, { override, appDefault, device: fallback }),
    [override, snapshot, appDefault, fallback]);
  return <Context.Provider value={effective}>{children}</Context.Provider>;
}

/** Hydration-safe civil clock refreshed at local midnight or on resume. */
export function useCivilClock(timeZone: string) {
  const [now, setNow] = useState<Date>();
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined' || typeof window.addEventListener !== 'function') return;
    let timer: number | undefined;
    /** Recalculate the next local midnight after a date, zone or visibility transition. */
    function refresh() {
      window.clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      const current = new Date();
      setNow(current);
      const midnight = nextCivilDay(current.getTime(), timeZone);
      timer = window.setTimeout(refresh, Math.max(1, midnight - current.getTime()));
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [timeZone]);
  return now;
}
