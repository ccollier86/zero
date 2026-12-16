/** Public native/mobile authentication client facade. */

import type {
  NativeAuthClient, NativeAuthClientOptions, NativeAuthState, NativeAuthStateListener,
  NativeSignInOptions, NativeSignUpOptions,
} from './client-types';
import { resolveNativeAuthConfig } from './config';
import { signOutNativeClient } from './client-sign-out';
import { NativeRuntimeLoader } from './runtime-loader';
import { NativeLifecycle, supersededOperation } from './lifecycle';
import type { NativeAuthRuntime } from './runtime';
import { NativeAuthStateStore } from './state-store';
import { NativeVaultStore } from './vault-store';

/** Create an OIDC public client; a client secret is neither accepted nor needed. */
export function createNativeAuthClient(options: NativeAuthClientOptions): NativeAuthClient {
  return new NativeAuthClientImpl(options);
}
class NativeAuthClientImpl implements NativeAuthClient {
  private readonly config;
  private readonly stateStore;
  private readonly vault;
  private readonly loader;
  private readonly lifecycle;
  private signingOut?: Promise<void>;

  constructor(options: NativeAuthClientOptions) {
    this.config = resolveNativeAuthConfig(options);
    this.stateStore = new NativeAuthStateStore(this.config.now, this.config.durableRefresh);
    this.vault = new NativeVaultStore(this.config.vault, this.config.storageNamespace, this.config.durableRefresh);
    this.lifecycle = new NativeLifecycle();
    this.loader = new NativeRuntimeLoader(
      this.config, this.vault, this.stateStore, this.lifecycle,
    );
  }

  get state(): NativeAuthState {
    return this.stateStore.state;
  }

  subscribe(listener: NativeAuthStateListener): () => void {
    return this.stateStore.subscribe(listener);
  }

  async initialize(): Promise<NativeAuthState> {
    this.assertNotSigningOut();
    await this.loader.initialize();
    return this.state;
  }

  async signIn(options?: NativeSignInOptions): Promise<NativeAuthState> {
    this.assertNotSigningOut();
    const generation = this.lifecycle.capture();
    const runtime = await this.loader.runtime();
    this.lifecycle.assertCurrent(generation);
    await runtime.flow.signIn(options, generation);
    this.loader.markInitialized();
    return this.state;
  }

  async signUp(options?: NativeSignUpOptions): Promise<NativeAuthState> {
    this.assertNotSigningOut();
    const generation = this.lifecycle.capture();
    const runtime = await this.loader.runtime();
    this.lifecycle.assertCurrent(generation);
    await runtime.flow.signUp(options, generation);
    this.loader.markInitialized();
    return this.state;
  }

  async completeAuthorization(callbackUrl: string, signal?: AbortSignal): Promise<NativeAuthState> {
    this.assertNotSigningOut();
    const generation = this.lifecycle.capture();
    const runtime = await this.loader.runtime();
    this.lifecycle.assertCurrent(generation);
    await runtime.flow.completeAuthorization(callbackUrl, signal, generation);
    this.loader.markInitialized();
    return this.state;
  }

  async refresh(): Promise<NativeAuthState> {
    const wasInitialized = this.loader.initialized;
    return this.useInitializedRuntime(async (runtime) => {
      if (wasInitialized) await runtime.sessions.refresh(true);
      return this.state;
    });
  }

  async listTenants() {
    return this.useInitializedRuntime(({ sessions }) => sessions.listTenants());
  }

  async switchTenant(tenantId: string): Promise<NativeAuthState> {
    return this.useInitializedRuntime(async ({ sessions }) => {
      await sessions.switchTenant(tenantId);
      return this.state;
    });
  }

  getUser() {
    return this.state.identity;
  }

  async getAccessToken(): Promise<string | null> {
    return this.useInitializedRuntime(({ sessions }) => sessions.accessToken());
  }

  fetch: NativeAuthClient['fetch'] = async (input, init, options) =>
    this.useInitializedRuntime((runtime) => runtime.fetch(input, init, options));

  signOut(): Promise<void> {
    if (this.signingOut) return this.signingOut;
    const pending = signOutNativeClient({
      config: this.config, vault: this.vault, lifecycle: this.lifecycle,
      loader: this.loader, state: this.stateStore,
    }).finally(() => {
      if (this.signingOut === pending) this.signingOut = undefined;
    });
    this.signingOut = pending;
    return pending;
  }

  private assertNotSigningOut(): void {
    if (this.signingOut) throw supersededOperation();
  }

  private async useInitializedRuntime<T>(action: (runtime: NativeAuthRuntime) => Promise<T>): Promise<T> {
    this.assertNotSigningOut();
    const generation = this.lifecycle.capture();
    const runtime = await this.loader.initializedRuntime();
    this.lifecycle.assertCurrent(generation);
    return action(runtime);
  }
}
