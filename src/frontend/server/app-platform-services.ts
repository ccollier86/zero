/** Runtime-backed service plugin composition mounted before application routes. */

import type { Elysia } from 'elysia';
import { WorkerService } from '../../workers/service';
import { ZERO_WORKER_SERVICE } from '../../runtime/service-keys';

import { createAIPlugin } from '../../ai';
import { isPolicyTrustedUserProperty } from '../../auth/auth-config';
import {
  createAuthMiddleware,
  type AuthMiddlewareAuthorizationOptions,
} from '../../auth/auth.middleware';
import { createAuthPlugin } from '../../auth/auth.plugin';
import type { AuthRuntime } from '../../auth/auth-runtime';
import type { TokenService } from '../../auth/token-service';
import {
  AuthError,
  type NormalizedAuthBehaviorConfig,
} from '../../auth/types';
import type { EmailRuntime } from '../../email';
import { createKvPlugin } from '../../kv';
import { createNotificationPlugin } from '../../notifications/notification.plugin';
import { createObservabilityPlugin } from '../../observability';
import { createPdfPlugin } from '../../pdf';
import { createRoomPlugin } from '../../rooms/room.plugin';
import {
  ZERO_AUTH_AUDIT_SERVICE,
  ZERO_AUTHORIZATION_KERNEL,
  ZERO_AUTHORIZATION_ROLE_SERVICE,
  ZERO_AUTH_REQUEST_CREDENTIAL_RESOLVER,
  ZERO_AUTH_STORE,
  ZERO_AUTH_TOKEN_SERVICE,
  ZERO_AI_SERVICE,
  ZERO_OBSERVABILITY_RUNTIME,
  ZERO_LOGGING_RUNTIME,
} from '../../runtime/service-keys';
import type { ZeroAppRuntime } from '../../runtime/zero-app-runtime';
import { createSchedulerPlugin } from '../../scheduler';
import { SchedulerService } from '../../scheduler/scheduler-service';
import { requireStorageCloudSchema } from '../../storage/cloud-schema';
import { createStoragePlugin } from '../../storage/storage.plugin';
import type { ReactiveDB } from '../../sync/reactive-db';
import { createPlatformTokenPlugin } from '../../tokens';
import { createVectorPlugin } from '../../vector';
import { createWorkflowPlugin } from '../../workflows';
import {
  NOT_REQUIRED_DATA_REALM_READINESS,
  type AppIdentityProjectionRuntime,
} from './identity-projection-runtime';
import type { ResolvedConfig } from './types';
import { createWorkflowExecutionServiceProvider } from './workflow-execution-services';
import { PresenceService, ZERO_GUARDIAN_PRESENCE } from '../../presence/presence-service';
import { ManagedPresencePublisher } from '../../presence/presence-managed-publisher';
import { createPresencePlugin } from '../../presence/presence.plugin';
import { composeManagedUserAvatars } from './app-user-avatars';
import { mountManagedBlog } from './app-blog';
import { mountManagedMessaging, nativePeerAudience } from './app-messaging';
import { mountManagedJobs, type ManagedJobsBinding } from './app-jobs';
import type { WorkflowService } from '../../workflows/workflow-service';
import { mountManagedCalendar } from './app-calendar';
import { calendarUsesManagedRealm } from '../../calendar/config';
import { ZERO_MESSAGING_JOBS } from '../../messaging/jobs';
import { registerMessagingJobWorkflow } from '../../messaging/jobs-workflow';
import { trustedSystemServiceDataScope } from '../../auth/service-data-scope';
import { ZERO_DATABASE_MANAGER } from '../../runtime/service-keys';
import { createAuthPlatformCodeEmitter } from '../../auth/auth-observability';
import { ManagedVectorVisualization, ZERO_VECTOR_VISUALIZATION } from '../../vector/visualization-managed';
import { createVectorVisualizationPlugin } from '../../vector/visualization.plugin';
import { ZERO_VECTOR_SERVICE } from '../../runtime/service-keys';
import { emitPlatformCodeTo } from '../../observability/sink';

interface MountPlatformServicesInput {
  readonly app: Elysia;
  readonly runtime: ZeroAppRuntime;
  readonly systemDB: ReactiveDB;
  readonly config: ResolvedConfig;
  readonly resourceAuthConfig: NormalizedAuthBehaviorConfig;
  readonly emailRuntime: EmailRuntime;
  readonly identityProjectionRuntime: AppIdentityProjectionRuntime | null;
}

/** Mount tokens, auth, and the platform's optional runtime services in order. */
export async function mountPlatformServices({
  app,
  runtime,
  systemDB,
  config,
  resourceAuthConfig,
  emailRuntime,
  identityProjectionRuntime,
}: MountPlatformServicesInput): Promise<void> {
  const getAuthStore = () => runtime.get(ZERO_AUTH_STORE);
  const getTokenService = () => runtime.get(ZERO_AUTH_TOKEN_SERVICE);
  const getRequestCredentialResolver = () => (
    runtime.get(ZERO_AUTH_REQUEST_CREDENTIAL_RESOLVER)
  );
  const authorization = {
    getRequestCredentialResolver,
    getAuthorizationKernel: () => runtime.get(ZERO_AUTHORIZATION_KERNEL),
    getPropertyStore: getAuthStore,
    getRoleAssignments: () => runtime.get(ZERO_AUTHORIZATION_ROLE_SERVICE),
  };
  const managedStartup: { auth: AuthRuntime | null } = { auth: null };
  const managedInitializers: Array<() => Promise<void>> = [];
  const workflowInitializers: Array<() => Promise<void>> = [];
  const workflowLifecycle: { stop?: () => Promise<void> } = {};
  let jobs: ManagedJobsBinding | null = null;

  app.use(createPlatformTokenPlugin({ db: systemDB, runtime }));

  if (config.auth !== false) {
    if (!config.migrate && runtime.require(ZERO_DATABASE_MANAGER).systemRuntime.sqlite.mode !== 'ephemeral') {
      requireStorageCloudSchema(systemDB, !!config.storage.cloud);
    }
    app.use(
      createAuthPlugin({
        db: systemDB,
        runtime,
        emailRuntime,
        accessTokenTTL: config.auth.accessTokenTTL,
        refreshTokenTTL: config.auth.refreshTokenTTL,
        audit: config.auth.audit,
        tenancy: config.auth.tenancy,
        authorization: config.auth.authorization,
        bootstrap: config.auth.bootstrap,
        registration: config.auth.registration,
        requestAdmission: config.auth.requestAdmission,
        refreshReplayPolicy: config.auth.refreshReplayPolicy,
        account: config.auth.account,
        mfa: config.auth.mfa,
        accountEmails: config.auth.accountEmails,
        branding: config.auth.branding,
        emails: config.auth.emails,
        userProperties: config.auth.userProperties,
        strictUserProperties: config.auth.strictUserProperties,
        nativeApps: config.auth.nativeApps,
        social: config.auth.social,
        apiKeys: config.auth.apiKeys,
        userProfile: config.auth.userProfile,
        presence: config.auth.presence,
        profileSchemaInstallAllowed: config.migrate || runtime.require(ZERO_DATABASE_MANAGER).systemRuntime.sqlite.mode === 'ephemeral',
        profileContactSchemaInstallAllowed: config.migrate || runtime.require(ZERO_DATABASE_MANAGER).systemRuntime.sqlite.mode === 'ephemeral',
        profileCompletionSchemaInstallAllowed: config.migrate || runtime.require(ZERO_DATABASE_MANAGER).systemRuntime.sqlite.mode === 'ephemeral',
        presenceSchemaInstallAllowed: config.migrate || runtime.require(ZERO_DATABASE_MANAGER).systemRuntime.sqlite.mode === 'ephemeral',
        socialSchemaInstallAllowed: config.migrate || runtime.require(ZERO_DATABASE_MANAGER).systemRuntime.sqlite.mode === 'ephemeral',
        phoneVerificationAdapter: config.auth.phoneVerificationAdapter,
        userAvatarReadPolicy: config.auth.userAvatarReadPolicy,
        identityProjection: identityProjectionRuntime?.lifecycle,
        dataRealmReadiness: identityProjectionRuntime
          ?? NOT_REQUIRED_DATA_REALM_READINESS,
        nativeIssuer: resourceAuthConfig.nativeApps.issuer
          ?? nativeIssuerFromPublicUrl(config.app.publicUrl),
        nativeAudience: config.app.publicUrl?.replace(/\/+$/, ''),
        webOrigin: config.app.publicUrl,
        onRuntimeCreated(created) {
          managedStartup.auth = created;
        },
        loginPath: config.loginPath,
        registrationPath: config.registrationPath,
      }),
    );

    app.use(createAuthMiddleware(getTokenService, {
      getRequestCredentialResolver,
      getAuthorizationKernel: authorization.getAuthorizationKernel,
      getPropertyStore: getAuthStore,
      getRoleAssignments: authorization.getRoleAssignments,
    }));
  }

  const observabilityRuntime = runtime.require(ZERO_OBSERVABILITY_RUNTIME);
  app.use(createObservabilityPlugin({
    config: config.observability,
    runtime: observabilityRuntime,
    authEnabled: config.auth !== false,
  }));

  if (config.ai !== false) {
    app.use(createAIPlugin({
      config: config.ai,
      authEnabled: config.auth !== false,
      runtime,
    }));
  }
  if (config.vector !== false) {
    app.use(createVectorPlugin({ config: config.vector, runtime }));
  }
  if (config.vectorVisualization !== false && config.vector !== false) {
    let visualization: ManagedVectorVisualization | null = null;
    app.use(createVectorVisualizationPlugin({ config: config.vectorVisualization, getService: () => visualization, getTokenService, authorization }));
    const visualizationConfig = config.vectorVisualization, vectorConfig = config.vector;
    managedInitializers.push(async () => {
      await managedStartup.auth!.start();
      const manager = runtime.require(ZERO_DATABASE_MANAGER);
      visualization = new ManagedVectorVisualization({ runtime: manager.systemRuntime, installAllowed: config.migrate || manager.systemRuntime.sqlite.mode === 'ephemeral',
        config: visualizationConfig, vectorConfig, ai: runtime.require(ZERO_AI_SERVICE), vectors: runtime.require(ZERO_VECTOR_SERVICE),
        emitCode: (definition, event) => emitPlatformCodeTo(observabilityRuntime, definition, event) });
      runtime.set(ZERO_VECTOR_VISUALIZATION, visualization);
      runtime.addCleanup(async () => { await visualization?.close(); runtime.clear(ZERO_VECTOR_VISUALIZATION, visualization ?? undefined); });
      await visualization.recoverInterrupted();
    });
  }
  if (config.pdf !== false) {
    app.use(createPdfPlugin({ config: config.pdf, runtime }));
  }
  if (config.kv !== false) {
    app.use(createKvPlugin({
      ...config.kv,
      runtime,
      onInitializerCreated(initialize) {
        managedInitializers.push(initialize);
      },
    }));
  }

  const scheduler = new SchedulerService({ observability: observabilityRuntime });
  const calendar = calendarUsesManagedRealm(config.calendar)
    ? (await import('./app-calendar-managed')).managedCalendarLifecycle({
      app, runtime, config, startAuth: async () => { await managedStartup.auth?.start(); },
    }, scheduler, async () => { await workflowLifecycle.stop?.(); }) : null;
  if (config.workers) {
    const workers = new WorkerService(config.workers);
    runtime.set(ZERO_WORKER_SERVICE, workers);
    runtime.addCleanup(async () => { runtime.clear(ZERO_WORKER_SERVICE, workers); await workers.close(); });
  }
  app.use(createSchedulerPlugin({
    runtime,
    getTokenService,
    service: scheduler,
  }));

  if (config.auth !== false) {
    const presencePolicy = resourceAuthConfig.presence;
    let presence: PresenceService | null = null;
    app.use(createPresencePlugin({ getService: () => presence, getTokenService, authorization }));
    managedInitializers.push(async () => {
      if (presencePolicy.enabled) await managedStartup.auth!.start();
      const manager = runtime.require(ZERO_DATABASE_MANAGER);
      if (presencePolicy.enabled) manager.start();
      const installAllowed = config.migrate || manager.systemRuntime.sqlite.mode === 'ephemeral';
      const publisher = presencePolicy.enabled ? new ManagedPresencePublisher(manager,
        config.migrate || manager.appRuntime.sqlite.mode === 'ephemeral', resourceAuthConfig.tenancy.mode)
        : { publish: async () => { throw new AuthError('Presence is disabled', 'AUTH_PRESENCE_DISABLED', 404); }, isReady: () => false };
      presence = new PresenceService(systemDB, presencePolicy, resourceAuthConfig.tenancy.mode, publisher, installAllowed,
        Date.now, crypto.randomUUID(), createAuthPlatformCodeEmitter(runtime));
      runtime.set(ZERO_GUARDIAN_PRESENCE, presence);
      const removeAdmission = presencePolicy.enabled && resourceAuthConfig.tenancy.mode === 'multi'
        ? manager.installTenantPresenceAdmission(tenantId => presence!.ensureScope(trustedSystemServiceDataScope({ scopeKind: 'tenant', tenantId }))) : null;
      runtime.addCleanup(async () => { removeAdmission?.(); await presence?.close(); runtime.clear(ZERO_GUARDIAN_PRESENCE, presence ?? undefined); });
      await presence.initialize();
    });
    app.use(createNotificationPlugin({
      db: systemDB,
      runtime,
      getTokenService,
      authorization,
      getScheduler: () => scheduler,
      onInitializerCreated(initialize) {
        managedInitializers.push(async () => { await managedStartup.auth!.start(); initialize(); });
      },
    }));
    app.use(createRoomPlugin({
      db: systemDB,
      runtime,
      getTokenService,
      authorization,
    }));
    const avatars = composeManagedUserAvatars(runtime, systemDB, resourceAuthConfig.userProfile,
      config.migrate || runtime.require(ZERO_DATABASE_MANAGER).systemRuntime.sqlite.mode === 'ephemeral',
      config.auth.userAvatarReadPolicy, config.messaging && config.messaging.nativePeerAvatars ? nativePeerAudience(runtime, authorization) : undefined);
    if (resourceAuthConfig.userProfile.enabled && resourceAuthConfig.userProfile.avatars.enabled) {
      managedInitializers.push(() => managedStartup.auth!.start());
    }
    app.use(avatars.plugin);
    app.use(createStoragePlugin({
      db: systemDB,
      localDir: config.storageDir,
      signingSecret: config.storage.signingSecret,
      onInitializerCreated(initialize) {
        managedInitializers.push(async () => { await managedStartup.auth!.start(); initialize(); });
      },
      onServiceCreated(storage) {
        avatars.onStorageCreated(storage);
        const logging = runtime.get(ZERO_LOGGING_RUNTIME);
        if (logging) runtime.addCleanup(logging.attachExportStorage(storage.privateObjects));
      },
      captureUploadGrantCommitFence: avatars.captureUploadGrantCommitFence,
      defaultPresignedTTL: config.storage.defaultPresignedTTL,
      studio: config.storage.studio,
      cloud: config.storage.cloud,
      runtime,
      getTokenService,
      authorization,
      getUserProperties: (userId) => getAuthStore()?.getProperties(userId) ?? {},
      getAuditService: () => runtime.get(ZERO_AUTH_AUDIT_SERVICE),
      isPolicyTrustedProperty: (key) => {
        const field = resourceAuthConfig.userProperties[key];
        return field ? isPolicyTrustedUserProperty(field) : false;
      },
    }));
    if (config.workflows !== false) {
      mountWorkflowService({
        app,
        runtime,
        systemDB,
        scheduler,
        managedInitializers: workflowInitializers,
        getTokenService,
        authorization,
        managedStartup,
        workflowConfig: config.workflows,
        // Keep the fixed activity registered when generation is switched off:
        // retained jobs must reconcile to review, not disappear from recovery.
        registerManaged: registry => {
          if (config.messaging) registerMessagingJobWorkflow(registry, () => runtime.require(ZERO_MESSAGING_JOBS));
          calendar?.register(registry);
        },
        ...(calendar ? { beforeRecovery: calendar.prepare, afterRecovery: calendar.start } : {}),
        onStopCreated: stop => { workflowLifecycle.stop = stop; },
        onServiceCreated: service => {
          runtime.get(ZERO_MESSAGING_JOBS)?.start(service);
          jobs?.bind(service);
        },
        onServiceRetired: async service => {
          await Promise.all([runtime.get(ZERO_MESSAGING_JOBS)?.retire(service), jobs?.retire(service), calendar?.retire(service)]);
        },
      });
    }
  }

  // Managed createApp() composition must settle async service recovery before
  // the app is published. Elysia's Bun adapter does not await onStart promises;
  // the plugin reuses this same single-flight initializer when listen() runs.
  await Promise.all(managedInitializers.map((initialize) => initialize()));
  await mountManagedBlog({ app, runtime, systemDB, config, authorization, startAuth: async () => { await managedStartup.auth?.start(); } });
  await mountManagedMessaging({ app, runtime, systemDB, config, authorization, startAuth: async () => { await managedStartup.auth?.start(); } });
  if (!calendar) await mountManagedCalendar({ app, runtime, config, startAuth: async () => { await managedStartup.auth?.start(); } });
  // Recovered activities may immediately use Storage/private messaging. Settle
  // those providers first; do not make them wait on the recovery they unblock.
  // Register a distinct dependant teardown before recovery can start work.
  if (workflowLifecycle.stop) runtime.addCleanup(async () => { await workflowLifecycle.stop?.(); });
  await Promise.all(workflowInitializers.map(initialize => initialize()));
  if (!calendar) jobs = await mountManagedJobs(app, runtime, config, scheduler);
}

interface WorkflowMountInput {
  readonly app: Elysia;
  readonly runtime: ZeroAppRuntime;
  readonly systemDB: ReactiveDB;
  readonly scheduler: SchedulerService;
  readonly managedInitializers: Array<() => Promise<void>>;
  readonly getTokenService: () => TokenService | null;
  readonly authorization: AuthMiddlewareAuthorizationOptions;
  readonly workflowConfig: Exclude<ResolvedConfig['workflows'], false>;
  readonly registerManaged?: (registry: import('../../workflows/workflow-registry').WorkflowRegistry) => void;
  readonly onStopCreated: (stop: () => Promise<void>) => void;
  readonly beforeRecovery?: (service: WorkflowService, context: { readonly signal: AbortSignal }) => Promise<void>;
  readonly afterRecovery?: (service: WorkflowService) => Promise<void>;
  readonly onServiceCreated: (service: WorkflowService) => void;
  readonly onServiceRetired: (service: WorkflowService) => Promise<void>;
  readonly managedStartup: {
    auth: AuthRuntime | null;
  };
}

function mountWorkflowService({
  app,
  runtime,
  systemDB,
  scheduler,
  managedInitializers,
  getTokenService,
  authorization,
  managedStartup,
  workflowConfig,
  registerManaged,
  onStopCreated,
  beforeRecovery,
  afterRecovery,
  onServiceCreated,
  onServiceRetired,
}: WorkflowMountInput): void {
  app.use(createWorkflowPlugin({
    db: systemDB,
    http: workflowConfig.http,
    runtime,
    scheduler,
    register: async registry => { registerManaged?.(registry); await workflowConfig.register?.(registry, { ai: runtime.get(ZERO_AI_SERVICE) }); },
    onServiceCreated: workflowConfig.onServiceCreated,
    shutdownGraceMs: workflowConfig.shutdownGraceMs,
    interactionAuthority: workflowConfig.interactionAuthority,
    executionServices: createWorkflowExecutionServiceProvider({ runtime }),
    ensureAuthReady: async () => {
      if (!managedStartup.auth) {
        throw new AuthError('Auth not initialized', 'AUTH_NOT_READY', 503);
      }
      await managedStartup.auth.start();
    },
    getTokenService,
    authorization,
  }, {
    managedStartup: true,
    onStopCreated,
    beforeRecovery,
    afterRecovery,
    onServiceCreated,
    onServiceRetired,
    onInitializerCreated(initialize) {
      managedInitializers.push(initialize);
    },
  }));
}

function nativeIssuerFromPublicUrl(publicUrl: string | undefined): string | undefined {
  return publicUrl ? `${publicUrl.replace(/\/+$/, '')}/auth` : undefined;
}
