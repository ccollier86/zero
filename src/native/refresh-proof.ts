/** Installation proof construction for the issuer's native refresh extension. */

import { throwIfAborted } from './abort';
import type { NativeCryptoAdapter, NativeRefreshProofSigner } from './adapter-types';
import { encodeBase64Url, utf8 } from './crypto';
import { NativeAuthError } from './errors';
import type { NativeStoredRefreshRecovery } from './oidc-types';

interface ProofClaims {
  refresh_attempt_id?: string;
  tenant_id?: string;
  refresh_proof_version?: 2;
  nonce?: string;
}

export interface NativeCredentialProof {
  readonly signer: NativeRefreshProof | undefined;
  readonly binding: NativeStoredRefreshRecovery;
  readonly beforeDispatch?: () => void;
}

export class NativeRefreshProof {
  constructor(
    private readonly signer: NativeRefreshProofSigner,
    private readonly crypto: NativeCryptoAdapter,
    readonly now: () => number,
  ) {}

  attemptId(): string {
    const value = this.crypto.randomBytes(16);
    if (value.length !== 16) throw unavailableProof();
    return encodeBase64Url(value);
  }

  async thumbprint(): Promise<string> {
    return (await this.loadKey()).thumbprint;
  }

  async create(
    endpoint: string,
    refreshToken: string,
    keyThumbprint: string,
    claims: ProofClaims,
  ): Promise<string> {
    const { jwk, thumbprint } = await this.loadKey();
    if (thumbprint !== keyThumbprint) {
      // A replacement key cannot continue a saved grant, even if it signs successfully.
      throw new NativeAuthError(
        'The installation signing key has changed.', 'NATIVE_REFRESH_KEY_LOST',
      );
    }
    const target = new URL(endpoint);
    target.search = '';
    target.hash = '';
    const protectedHeader = encodeBase64Url(utf8(JSON.stringify({
      typ: 'dpop+jwt', alg: 'ES256', jwk,
      ...(claims.refresh_proof_version === 2 ? { zero_native_proof: 2 } : {}),
    })));
    const payload = encodeBase64Url(utf8(JSON.stringify({
      htu: target.href,
      htm: 'POST',
      iat: Math.floor(this.now() / 1000),
      jti: this.attemptId(),
      refresh_token_hash: await this.hash(refreshToken),
      ...claims,
    })));
    const signingInput = protectedHeader + '.' + payload;
    let signature: Uint8Array;
    try {
      signature = await this.signer.sign(utf8(signingInput));
    } catch (error) {
      throw unavailableProof(error);
    }
    if (!(signature instanceof Uint8Array) || signature.byteLength !== 64) throw unavailableProof();
    return signingInput + '.' + encodeBase64Url(signature);
  }

  private async loadKey() {
    try {
      const { crv, kty, x, y } = await this.signer.publicKey();
      if (crv !== 'P-256' || kty !== 'EC' || !isCoordinate(x) || !isCoordinate(y)) throw unavailableProof();
      // RFC 7638 orders exactly these four public JWK members lexicographically.
      const jwk = { crv, kty, x, y };
      return { jwk, thumbprint: await this.hash(JSON.stringify(jwk)) };
    } catch (error) {
      throw unavailableProof(error);
    }
  }

  private async hash(value: string): Promise<string> {
    return encodeBase64Url(await this.crypto.sha256(utf8(value)));
  }
}

export async function credentialProofHeader(
  proof: NativeCredentialProof,
  endpoint: string,
  token: string,
  claims: ProofClaims,
  signal?: AbortSignal,
): Promise<string> {
  if (!proof.signer) throw unavailableProof();
  const value = await proof.signer.create(endpoint, token, proof.binding.keyThumbprint, claims);
  if (signal) throwIfAborted(signal);
  return value;
}

function isCoordinate(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function unavailableProof(error?: unknown): NativeAuthError {
  if (error instanceof NativeAuthError
    && (error.code === 'NATIVE_REFRESH_KEY_LOST' || error.code === 'NATIVE_STORAGE_LOCKED')) return error;
  return new NativeAuthError(
    'The installation signing key is unavailable.', 'NATIVE_REFRESH_PROOF_UNAVAILABLE',
  );
}
