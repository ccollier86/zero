/**
 * App-local lifecycle owner for the workflow registry, service, and jobs.
 *
 * Registration finishes before recovery, publication happens only after
 * recovery, and teardown drains execution before its database/runtime owner.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { AuthMiddlewareAuthorizationOptions } from '../auth/auth.middleware';
import {
  getAuthRequestCredentialResolver,
  getAuthStore,
  getAuthorizationKernel,
  getAuthorizationRoleService,
  getTokenService as getDefaultTokenService,
} from '../auth/auth.plugin';
import type { TokenService } from '../auth/token-service';
import { OBS_CODES } from '../observability/codes';
import {
  ZERO_AUTHORIZATION_KERNEL,
  ZERO_AUTHORIZATION_ROLE_SERVICE,
  ZERO_AUTH_REQUEST_CREDENTIAL_RESOLVER,
  ZERO_AUTH_STORE,
  ZERO_AUTH_TOKEN_SERVICE,
  ZERO_SCHEDULER_SERVICE,
  ZERO_WORKFLOW_REGISTRY,
  ZERO_WORKFLOW_SERVICE,
} from '../runtime/service-keys';
import type { ZeroAppRuntime } from '../runtime/zero-app-runtime';
import { getScheduler, type SchedulerService } from '../scheduler';
import type { ReactiveDB } from '../sync/reactive-db';
import { AuthWorkflowExecutionAuthorityProvider } from './auth-workflow-execution-authority';
import {
  WorkflowExecutionAuthorityStore,
  type WorkflowExecutionServiceProvider,
} from './workflow-execution-authority';
import { WorkflowError, formatWorkflowError } from './workflow-error';
import type { WorkflowInteractionAuthority } from './workflow-interaction-authority';
import { WorkflowRegistry } from './workflow-registry';
import {
  getCurrentWorkflowRuntimeOwner,
  publishWorkflowRuntimeOwner,
  type PublishedWorkflowRuntimeOwner,
} from './workflow-runtime-owner-store';
import { createWorkflowSchedulerOwner } from './workflow-scheduler-owner';
import { defineWorkflowTables } from './workflow-schema';
import { assertNoLegacyWorkflowMigrationHold } from './workflow-legacy-migration-boundary';
import { WorkflowService } from './workflow-service';
import { workflowDeferredStarts } from './workflow-deferred-start-bridge';
import { resolveWorkflowShutdownGraceMs } from './workflow-shutdown-policy';
import { reacquireWorkflowOwner, withinRecoveryGrace, ZERO_WORKFLOW_READINESS, type WorkflowReadiness } from './workflow-owner-recovery';
import type { WorkflowRuntimeOwnershipOptions } from './workflow-runtime-owner-lease';
import {
  createWorkflowObservability,
  type WorkflowObservability,
} from './workflow-observability';

export interface WorkflowPluginConfig {
  db: ReactiveDB;
  /** False omits the native definition, instance, event and lifecycle HTTP surfaces, not runtime ownership. */
  http?: boolean;
  /** App-local owner used by managed createApp() composition. */
  runtime?: ZeroAppRuntime;
  /** Concrete app scheduler. Managed apps should always inject this. */
  scheduler?: SchedulerService;
  /** Register all handlers and definitions before recovery begins. */
  register?: (registry: WorkflowRegistry) => void | Promise<void>;
  /** Compatibility synchronous registration hook. Prefer register. */
  onRegistryCreated?: (registry: WorkflowRegistry) => void;
  /** Explicit token dependency for app-local composition and tests. */
  getTokenService?: () => TokenService | null;
  /** Guardian request authorization dependencies. */
  authorization?: AuthMiddlewareAuthorizationOptions;
  /** Managed-app readiness boundary run before auth capture and recovery. */
  ensureAuthReady?: () => Promise<void>;
  /** Request-equivalent, scope-closed service facade exposed as ctx.zero. */
  executionServices?: WorkflowExecutionServiceProvider;
  /** Maximum wait for cooperative handler cancellation during shutdown. */
  shutdownGraceMs?: number;
  /** Guardian/app policy adapter for graph interaction responders. */
  interactionAuthority?: WorkflowInteractionAuthority;
  /** Managed app-factory seam for awaiting startup before publication. */
  onInitializerCreated?: (initialize: () => Promise<void>) => void;
  /** Observe the recovered, published service owned by this app. */
  onServiceCreated?: (service: WorkflowService) => void;
}

export type WorkflowPluginLifecycleOptions = {
  /** Internal app bindings and a deterministic owner clock for lifecycle tests. */
  onServiceRetired?: (service: WorkflowService) => Promise<void>;
  runtimeOwnership?: WorkflowRuntimeOwnershipOptions;
} & (
  | {
      managedStartup?: false;
      onInitializerCreated?: (initialize: () => Promise<void>) => void;
      onStopCreated?: (stop: () => Promise<void>) => void;
      onServiceCreated?: (service: WorkflowService) => void;
    }
  | {
      managedStartup: true;
      onInitializerCreated: (initialize: () => Promise<void>) => void;
      onStopCreated?: (stop: () => Promise<void>) => void;
      onServiceCreated?: (service: WorkflowService) => void;
      /** @internal Construct dormant native evidence providers before recovered
       * activities can run. This service is not yet published/request-ready.
       * Never wait for initialize()/recovery from inside this dependency hook.
       */
      beforeRecovery?: (service: WorkflowService, context: { readonly signal: AbortSignal }) => Promise<void>;
      afterRecovery?: (service: WorkflowService) => Promise<void>;
    });

export interface WorkflowPluginRuntimeOwner {
  readonly registry: WorkflowRegistry;
  readonly observability: WorkflowObservability;
  readonly getTokenService: () => TokenService | null;
  readonly authorization: AuthMiddlewareAuthorizationOptions;
  readonly managedStartup: boolean;
  initialize(): Promise<void>;
  initializeForRequest(): Promise<void>;
  requireReadyService(): WorkflowService;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Compatibility getter for the most recently composed live owner. */
export function getWorkflowRegistry(): WorkflowRegistry | null {
  const owner = getCurrentWorkflowRuntimeOwner();
  return owner?.visible ? owner.registry : null;
}

/** Compatibility getter; managed code should use ZERO_WORKFLOW_SERVICE. */
export function getWorkflowService(): WorkflowService | null {
  const owner = getCurrentWorkflowRuntimeOwner();
  return owner?.visible ? owner.service : null;
}

/** Drain the compatibility-visible workflow owner, if one exists. */
export async function stopWorkflowRuntime(): Promise<void> {
  const owner = getCurrentWorkflowRuntimeOwner();
  await owner?.stop();
}

export function createWorkflowPluginRuntimeOwner(
  config: WorkflowPluginConfig,
  lifecycleOptions: WorkflowPluginLifecycleOptions = {},
): WorkflowPluginRuntimeOwner {
  const observability = createWorkflowObservability(config.db, config.runtime);
  try {
    defineWorkflowTables(config.db);
  } catch (error) {
    observability.emitNow(OBS_CODES.WORKFLOWS_STARTUP_FAILED, {
      error,
      metadata: { phase: 'schema' },
    });
    throw workflowStartupError(error);
  }

  const registry = new WorkflowRegistry();
  const getWorkflowTokenService = config.getTokenService
    ?? (config.runtime
      ? () => config.runtime!.get(ZERO_AUTH_TOKEN_SERVICE)
      : getDefaultTokenService);
  const getKernel = config.authorization?.getAuthorizationKernel
    ?? (config.runtime
      ? () => config.runtime!.get(ZERO_AUTHORIZATION_KERNEL)
      : getAuthorizationKernel);
  const getProperties = config.authorization?.getPropertyStore
    ?? (config.runtime
      ? () => config.runtime!.get(ZERO_AUTH_STORE)
      : getAuthStore);
  const getRoleAssignments = config.authorization?.getRoleAssignments
    ?? (config.runtime
      ? () => config.runtime!.get(ZERO_AUTHORIZATION_ROLE_SERVICE)
      : getAuthorizationRoleService);
  const getRequestCredentialResolver =
    config.authorization?.getRequestCredentialResolver
    ?? (config.runtime
      ? () => config.runtime!.get(ZERO_AUTH_REQUEST_CREDENTIAL_RESOLVER)
      : getAuthRequestCredentialResolver);
  const authorization: AuthMiddlewareAuthorizationOptions = {
    ...config.authorization,
    getAuthorizationKernel: getKernel,
    getPropertyStore: getProperties,
    getRoleAssignments,
    getRequestCredentialResolver,
  };

  let service: WorkflowService | null = null;
  let startingService: WorkflowService | null = null;
  let lostService: WorkflowService | null = null;
  let initializePromise: Promise<void> | null = null;
  let recoveryTask: Promise<void> | null = null;
  let stopPromise: Promise<void> | null = null;
  let stopped = false;
  const preparationLifetime = new AbortController();
  let dependencyPreparation: Promise<void> | null = null;
  let lifecycleStarted = false;
  let state: WorkflowReadiness = 'not-ready';
  const shutdown = new AbortController();
  // A lease fence can trip in a rollback-only transaction or request audit
  // lifetime. Never inherit either context into the supervisor or heartbeat.
  const inOwnerContext = AsyncLocalStorage.snapshot();
  const readiness = (): WorkflowReadiness => {
    if (state !== 'ready') return state;
    if (!service) return 'not-ready';
    try {
      workflowDeferredStarts(service).assertRuntimeCurrent();
      return 'ready';
    } catch {
      return state === 'ready' ? 'not-ready' : state;
    }
  };
  let runtimeCleanupRegistration: (() => void) | null = null;
  const disposalByService = new WeakMap<WorkflowService, Promise<void>>();
  const scheduler = createWorkflowSchedulerOwner(
    () => service,
    () => config.scheduler
      ?? config.runtime?.get(ZERO_SCHEDULER_SERVICE)
      ?? getScheduler(),
  );
  const publishedOwner: PublishedWorkflowRuntimeOwner = {
    registry,
    service: null,
    visible: true,
    stop,
  };
  const unpublishOwner = publishWorkflowRuntimeOwner(publishedOwner);
  config.runtime?.set(ZERO_WORKFLOW_REGISTRY, registry);
  config.runtime?.set(ZERO_WORKFLOW_READINESS, readiness);

  const retireLostService = (target: WorkflowService, drained: Promise<boolean>): void => {
    if (service !== target && startingService !== target) return;
    const replace = !stopped && service === target && state === 'ready';
    if (service === target) service = null;
    if (startingService === target) startingService = null;
    lostService = target;
    state = 'recovering';
    if (publishedOwner.service === target) publishedOwner.service = null;
    config.runtime?.clear(ZERO_WORKFLOW_SERVICE, target);
    // Loss during startup is already owned by that generation's failure path.
    if (!replace) return;
    recoveryTask = inOwnerContext(async () => {
      try {
        const grace = resolveWorkflowShutdownGraceMs(config.shutdownGraceMs);
        const detached = Promise.all([
          (async () => scheduler.stop())(),
          lifecycleOptions.onServiceRetired?.(target),
          drained,
        ]);
        const [, , safe] = await withinRecoveryGrace(detached, grace, shutdown.signal);
        if (!safe) throw new WorkflowError('Workflow attempts did not drain', 'WORKFLOW_DRAINING', 503);
        await disposeOnce(target);
        if (lostService === target) lostService = null;
        await reacquireWorkflowOwner(shutdown.signal, () => initializeGeneration(true));
      } catch (error) {
        if (stopped) return;
        state = 'restart-required';
        observability.emitNow(OBS_CODES.WORKFLOWS_RECOVERY_FAILED, {
          error, metadata: { phase: 'restart-required' },
        });
      }
    });
  };

  const hideOwner = (expectedService: WorkflowService | null = null): void => {
    publishedOwner.visible = false;
    publishedOwner.service = null;
    if (expectedService) {
      config.runtime?.clear(ZERO_WORKFLOW_SERVICE, expectedService);
    }
    config.runtime?.clear(ZERO_WORKFLOW_REGISTRY, registry);
    config.runtime?.clear(ZERO_WORKFLOW_READINESS, readiness);
    unpublishOwner();
  };

  let registration: Promise<void>;
  try {
    config.onRegistryCreated?.(registry);
    registration = Promise.resolve(config.register?.(registry)).then(() => undefined);
  } catch (error) {
    hideOwner();
    observability.emitNow(OBS_CODES.WORKFLOWS_STARTUP_FAILED, {
      error,
      metadata: { phase: 'registration' },
    });
    throw workflowStartupError(error);
  }
  void registration.catch(() => undefined);

  const disposeOnce = (target: WorkflowService): Promise<void> => {
    const existing = disposalByService.get(target);
    if (existing) return existing;
    const disposing = Promise.resolve().then(() => target.dispose());
    disposalByService.set(target, disposing);
    return disposing;
  };

  const assertStarting = (): void => {
    if (stopped || (config.runtime && config.runtime.get(ZERO_WORKFLOW_REGISTRY) !== registry)) {
      throw new WorkflowError(
        'Workflow service stopped during startup',
        'WORKFLOW_STARTUP_FAILED',
        503,
      );
    }
  };

  const initialize = (): Promise<void> => {
    if (initializePromise) return initializePromise;
    if (stopped) {
      return Promise.reject(new WorkflowError(
        'Workflow service is not available',
        'WORKFLOW_NOT_READY',
        503,
      ));
    }

    initializePromise = initializeGeneration(false);
    void initializePromise.catch(() => undefined);
    return initializePromise;
  };

  const initializeGeneration = async (replacing: boolean): Promise<void> => {
    let created: WorkflowService | null = null;
    let startupPhase = 'registration';
    try {
      await registration;
      assertStarting();
      startupPhase = 'auth-readiness';
      const auth = config.ensureAuthReady?.();
      if (replacing && auth) await withinRecoveryGrace(auth, resolveWorkflowShutdownGraceMs(config.shutdownGraceMs), shutdown.signal);
      else await auth;
      assertStarting();

      const tokens = getWorkflowTokenService();
      assertNoLegacyWorkflowMigrationHold(config.db);
      const kernel = getKernel();
      const properties = getProperties();
      const authorityStore = new WorkflowExecutionAuthorityStore(config.db);
      const authorityProvider = tokens && kernel && properties
        ? new AuthWorkflowExecutionAuthorityProvider({
            tokens,
            requestCredentials: getRequestCredentialResolver(),
            kernel,
            properties,
            roleAssignments: getRoleAssignments(),
            authorityStore,
          })
        : null;
      if (config.runtime && !authorityProvider) {
        throw new WorkflowError(
          'Guardian workflow authority services are not available',
          'WORKFLOW_STARTUP_FAILED',
          503,
        );
      }

      startupPhase = 'recovery';
      let recoveringService!: WorkflowService;
      recoveringService = new WorkflowService(config.db, registry, {
        tenancyMode: kernel?.tenancy.mode ?? 'single',
        shutdownGraceMs: config.shutdownGraceMs,
        interactionAuthority: config.interactionAuthority,
        authorityStore,
        authorityProvider,
        serviceProvider: config.executionServices ?? null,
        observability,
        runtimeOwnership: lifecycleOptions.runtimeOwnership,
        onRuntimeOwnershipLost: (_error, drained) => retireLostService(recoveringService, drained),
      });
      created = recoveringService;
      startingService = recoveringService;
      if (lifecycleOptions.managedStartup && lifecycleOptions.beforeRecovery) {
        startupPhase = 'dependencies';
        dependencyPreparation = Promise.resolve().then(() => {
          assertStarting();
          return lifecycleOptions.beforeRecovery!(recoveringService, Object.freeze({ signal: preparationLifetime.signal }));
        });
        await dependencyPreparation;
        assertStarting();
      }
      startupPhase = 'recovery';
      let publicationStarted = false;
      let publicationCompleted = false;
      let recovered: number;
      try {
        recovered = await recoveringService.recoverInFlight(() => {
          publicationStarted = true;
          assertStarting();
          if (replacing && lifecycleStarted) scheduler.start();
          service = recoveringService;
          startingService = null;
          publishedOwner.service = recoveringService;
          config.runtime?.set(ZERO_WORKFLOW_SERVICE, recoveringService);
          try {
            lifecycleOptions.onServiceCreated?.(recoveringService);
            config.onServiceCreated?.(recoveringService);
            assertStarting();
            workflowDeferredStarts(recoveringService).assertRuntimeCurrent();
            publicationCompleted = true;
          } catch (error) {
            config.runtime?.clear(ZERO_WORKFLOW_SERVICE, recoveringService);
            publishedOwner.service = null;
            service = null;
            startingService = recoveringService;
            throw error;
          }
        });
      } catch (error) {
        observability.emitNow(
          publicationStarted && !publicationCompleted
            ? OBS_CODES.WORKFLOWS_PUBLICATION_FAILED
            : OBS_CODES.WORKFLOWS_RECOVERY_FAILED,
          { error, metadata: { phase: publicationStarted ? 'publication' : 'recovery' } },
        );
        if (publicationStarted && !publicationCompleted) startupPhase = 'publication';
        throw error;
      }
      assertStarting();
      workflowDeferredStarts(recoveringService).assertRuntimeCurrent();
      if (lifecycleOptions.managedStartup && lifecycleOptions.afterRecovery) {
        await lifecycleOptions.afterRecovery(recoveringService);
        assertStarting();
        workflowDeferredStarts(recoveringService).assertRuntimeCurrent();
      }
      state = 'ready';
      if (recovered > 0) {
        observability.emitNow(OBS_CODES.WORKFLOWS_RECOVERED, { metadata: { recovered } });
      }
      observability.emitNow(OBS_CODES.WORKFLOWS_INITIALIZED);
    } catch (error) {
      if (replacing && !created) throw error;
      const failedService = service ?? startingService ?? created;
      service = null;
      startingService = null;
      if (!replacing) {
        lifecycleStarted = false;
        hideOwner(failedService);
      } else {
        publishedOwner.service = null;
        if (failedService) config.runtime?.clear(ZERO_WORKFLOW_SERVICE, failedService);
      }
      const failures: unknown[] = [error];
      if (failedService) {
        try {
          const retiring = lifecycleOptions.onServiceRetired?.(failedService);
          if (retiring && replacing) {
            await withinRecoveryGrace(retiring, resolveWorkflowShutdownGraceMs(config.shutdownGraceMs), shutdown.signal);
          } else await retiring;
        } catch (retirementError) {
          failures.push(retirementError);
        }
        try {
          await disposeOnce(failedService);
        } catch (disposeError) {
          failures.push(disposeError);
        }
        if (lostService === failedService) lostService = null;
      }
      // A failed managed initialization unpublishes this owner, so the
      // process-wide compatibility stop helper can no longer find it. Release
      // the jobs here rather than waiting for an eventual Elysia stop hook.
      try {
        scheduler.stop();
      } catch (schedulerError) {
        failures.push(schedulerError);
      }
      const failure = failures.length === 1
        ? failures[0]
        : new AggregateError(failures, 'Workflow startup and cleanup both failed');
      observability.emitNow(OBS_CODES.WORKFLOWS_STARTUP_FAILED, {
        error: failure,
        metadata: { phase: startupPhase },
      });
      // Never retry after recovery may have dispatched physical work.
      if (replacing) throw new AggregateError(failures, 'Workflow replacement failed');
      throw workflowStartupError(failure);
    }
  };

  function stop(): Promise<void> {
    if (stopPromise) return stopPromise;
    stopped = true;
    preparationLifetime.abort(new WorkflowError('Workflow preparation stopped', 'WORKFLOW_NOT_READY', 503));
    shutdown.abort();
    state = 'not-ready';
    lifecycleStarted = false;
    stopPromise = (async () => {
      const failures: unknown[] = [];
      try {
        scheduler.stop();
      } catch (error) {
        failures.push(error);
      }
      const current = service ?? startingService ?? lostService;
      service = null;
      startingService = null;
      lostService = null;
      hideOwner(current);
      if (current) {
        // A dependency factory can still be closing resources constructed after
        // cancellation. Do not dispose its workflow/authority provider beneath
        // that physical callback or claim cancellation made it disappear.
        await dependencyPreparation?.catch(() => undefined);
        const initialization = initializePromise?.catch(() => undefined);
        const settlements = await Promise.allSettled([
          disposeOnce(current),
          ...(initialization ? [initialization] : []),
        ]);
        for (const settlement of settlements) {
          if (settlement.status === 'rejected') failures.push(settlement.reason);
        }
      }
      // Cancellation interrupts backoff and Guardian admission. A candidate
      // that already acquired must finish its own rollback before DB teardown.
      try {
        await recoveryTask;
      } catch (error) {
        failures.push(error);
      }
      runtimeCleanupRegistration?.();
      runtimeCleanupRegistration = null;
      throwFailures(failures, 'Workflow shutdown failed');
      observability.emitNow(OBS_CODES.WORKFLOWS_STOPPED);
    })().catch((error) => {
      observability.emitNow(OBS_CODES.APP_LIFECYCLE_FAILED, {
        error,
        metadata: { phase: 'stop', plugin: 'workflows' },
      });
      throw error;
    });
    void stopPromise.catch(() => undefined);
    return stopPromise;
  }

  try {
    config.onInitializerCreated?.(initialize);
    lifecycleOptions.onInitializerCreated?.(initialize);
    lifecycleOptions.onStopCreated?.(stop);
    runtimeCleanupRegistration = config.runtime?.addCleanup(stop) ?? null;
  } catch (error) {
    stopped = true;
    hideOwner();
    observability.emitNow(OBS_CODES.WORKFLOWS_STARTUP_FAILED, {
      error,
      metadata: { phase: 'lifecycle-publication' },
    });
    throw workflowStartupError(error);
  }

  const initializeForRequest = async (): Promise<void> => {
    if (!lifecycleStarted || stopped || state === 'recovering' || state === 'restart-required') {
      throw new WorkflowError(
        'Workflow service is not available',
        'WORKFLOW_NOT_READY',
        503,
      );
    }
    await initialize();
  };

  const requireReadyService = (): WorkflowService => {
    if (!service) {
      throw new WorkflowError(
        'Workflow service is not available',
        'WORKFLOW_NOT_READY',
        503,
      );
    }
    return service;
  };

  const start = async (): Promise<void> => {
    try {
      assertStarting();
      if (state !== 'recovering' && state !== 'restart-required') scheduler.start();
      lifecycleStarted = true;
    } catch (error) {
      observability.emitNow(OBS_CODES.WORKFLOWS_STARTUP_FAILED, {
        error,
        metadata: { phase: 'scheduler' },
      });
      throw workflowStartupError(error);
    }
    if (!lifecycleOptions.managedStartup) await initialize();
  };

  return {
    registry,
    observability,
    getTokenService: getWorkflowTokenService,
    authorization,
    managedStartup: lifecycleOptions.managedStartup === true,
    initialize,
    initializeForRequest,
    requireReadyService,
    start,
    stop,
  };
}

function workflowStartupError(error?: unknown): WorkflowError {
  if (error instanceof WorkflowError
    && (error.code === 'WORKFLOW_STARTUP_FAILED'
      || error.code === 'WORKFLOW_NOT_READY'
      || error.code === 'WORKFLOW_RUNTIME_OWNED'
      || error.code === 'WORKFLOW_LEGACY_MIGRATION_REQUIRED'
      || error.code === 'WORKFLOW_RUNTIME_LEASE_LOST')) {
    return error;
  }
  const detail = error === undefined ? '' : `: ${formatWorkflowError(error)}`;
  return new WorkflowError(
    `Workflow service failed to start${detail}`,
    'WORKFLOW_STARTUP_FAILED',
    503,
  );
}

function throwFailures(failures: unknown[], message: string): void {
  if (failures.length === 0) return;
  if (failures.length === 1) throw failures[0];
  throw new AggregateError(failures, message);
}
