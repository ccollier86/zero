/** Invalidation carries no identity, zone or profile data. Subscribers reread their own authorized profile. */
const key = '__zero_profile_updated';

export function notifyProfileUpdate() {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new Event(key));
  try {
    window.localStorage.setItem(key, globalThis.crypto?.randomUUID?.() ?? String(Math.random()));
  } catch { /* Other tabs can revalidate on focus when storage is unavailable. */ }
}

/** Observe acknowledged core profile updates in this tab or another same-origin tab. */
export function subscribeProfileUpdates(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const storage = (event: StorageEvent) => { if (event.key === key) callback(); };
  window.addEventListener(key, callback);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener(key, callback);
    window.removeEventListener('storage', storage);
  };
}
