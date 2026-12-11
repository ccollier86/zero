import type { RefreshKeyStore } from './auth-refresh-proof';

/** Synthetic in-memory persistence; browser qualification exercises real IDB. */
export function syntheticKeys(): RefreshKeyStore {
  let pair: CryptoKeyPair | undefined;
  return async (_namespace, create) => {
    if (create && !pair) pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'],
    );
    return pair;
  };
}
