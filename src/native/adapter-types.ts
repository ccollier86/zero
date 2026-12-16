/**
 * Native platform adapter contracts. The SDK owns OIDC policy while host apps
 * own operating-system browser, callback, vault, and crypto integrations.
 */

/** Async OS-backed secret storage used for refresh tokens and pending PKCE state. */
export interface NativeSecureVault {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** Exclusive across processes sharing this session. Cancel queued acquisition on abort. */
  withSessionLock?<T>(key: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T>;
  /** Return only durably committed data. Revisions must never repeat, including after deletion. */
  readSession?(key: string): Promise<{ revision: string; value: string | null }>;
  /** Compare the revision and commit the new value and revision in one durable transaction. */
  compareAndSetSession?(key: string, expectedRevision: string, value: string | null): Promise<boolean>;
}

/** Opens authorization URLs in the system browser, never an embedded webview. */
export interface NativeSystemBrowser {
  open(url: string, options?: { signal?: AbortSignal }): Promise<void>;
  close?(): Promise<void>;
}

/** One armed custom-URI, claimed-HTTPS, or loopback callback capture. */
export interface NativeCallbackSession {
  readonly redirectUri: string;
  waitForCallback(signal?: AbortSignal): Promise<string>;
  dispose(): Promise<void>;
}

/** Creates and arms a callback capture before the system browser is opened. */
export interface NativeCallbackAdapter {
  prepare(options: {
    redirectUri?: string;
    signal?: AbortSignal;
  }): Promise<NativeCallbackSession>;
}

/** Cryptographically secure primitives required by PKCE and OIDC validation. */
export interface NativeCryptoAdapter {
  randomBytes(length: number): Uint8Array;
  sha256(value: Uint8Array): Promise<Uint8Array>;
}

/** Stable per-installation P-256 key. The private key stays in platform secure storage. */
export interface NativeRefreshProofSigner {
  publicKey(): Promise<{ kty: 'EC'; crv: 'P-256'; x: string; y: string }>;
  /** Sign the JWS signing input with ES256 and return its 64-byte JOSE signature. */
  sign(signingInput: Uint8Array): Promise<Uint8Array>;
}

/** Fetch contract injectable by native wrappers and deterministic tests. */
export type NativeFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;
