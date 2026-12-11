/** One non-exportable signing key per normalized browser auth namespace. */
export type RefreshKeyStore = (
  namespace: string, create: boolean, signal: AbortSignal,
) => Promise<CryptoKeyPair | undefined>;

export interface PendingRefresh {
  version: 2;
  predecessor: string;
  attemptId: string;
  keyId: string;
  createdAt: number;
  sends: number;
  namespace: string;
  scopeId: string;
  revision: number;
}

export function browserRefreshKeyStore(): RefreshKeyStore | null {
  // Feature absence is the legacy case. A throwing getter, blocked database,
  // failed write or missing existing key is NOT permission to downgrade.
  if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle
    || typeof crypto.randomUUID !== 'function') return null;
  return loadInstallationKey;
}

const STORE = 'installations';
const loadInstallationKey: RefreshKeyStore = async (namespace, create, signal) => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('__zero_auth_refresh_keys_v1', 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    const transact = (insert?: CryptoKeyPair) => new Promise<CryptoKeyPair | undefined>((resolve, reject) => {
      signal.throwIfAborted();
      const tx = db.transaction(STORE, insert ? 'readwrite' : 'readonly');
      const store = tx.objectStore(STORE);
      const read = insert ? undefined : store.get(namespace);
      // Never replace an existing key, even if a suspended tab loses its lease.
      if (insert) store.add(insert, namespace);
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(read?.result);
    });
    const persisted = await transact();
    if (persisted !== undefined || !create) return persisted;
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'],
    );
    await transact(pair);
    // Sign using the structured clone, not a key available only to this tab.
    return await transact();
  } finally {
    db.close();
  }
};

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

const encoder = new TextEncoder();
const encode = (value: object) => base64url(encoder.encode(JSON.stringify(value)));
const digest = async (value: string) => base64url(await crypto.subtle.digest('SHA-256', encoder.encode(value)));

export async function signRefresh(
  load: RefreshKeyStore,
  attempt: Omit<PendingRefresh, 'keyId'> & { keyId?: string },
  url: string,
  signal: AbortSignal,
): Promise<{ proof: string; keyId: string }> {
  const pair = await load(attempt.namespace, attempt.keyId === undefined, signal);
  if (!pair || pair.privateKey.extractable !== false || pair.privateKey.type !== 'private') {
    throw new Error('Browser refresh signing key unavailable');
  }
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  if (kty !== 'EC' || crv !== 'P-256' || !x || !y) throw new Error('Invalid browser refresh key');
  const jwk = { kty, crv, x, y };
  const keyId = await digest(JSON.stringify(jwk));
  if (attempt.keyId !== undefined && attempt.keyId !== keyId) {
    throw new Error('Browser refresh signing key changed');
  }
  const header = encode({ typ: 'zero-web-refresh+jwt', alg: 'ES256', jwk });
  const claims = encode({
    iat: Math.floor(Date.now() / 1_000), jti: crypto.randomUUID(), attemptId: attempt.attemptId,
    tokenHash: await digest(attempt.predecessor), htm: 'POST', htu: url,
  });
  const message = encoder.encode(`${header}.${claims}`);
  const algorithm = { name: 'ECDSA', hash: 'SHA-256' };
  const signature = await crypto.subtle.sign(algorithm, pair.privateKey, message);
  if (!await crypto.subtle.verify(algorithm, pair.publicKey, signature, message)) {
    throw new Error('Unusable browser refresh signing key');
  }
  return { keyId, proof: `${header}.${claims}.${base64url(signature)}` };
}
