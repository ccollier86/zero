import {
  SYNC_TABLE_MUTATION_VALIDATOR,
  type ClientTableDef,
  type DeclaredSyncMode,
  type ReactiveDBConfig,
  type SyncMode,
  type SyncTableMutationValidator,
  type TableSchema,
} from '../../sync/types';
import type { SyncPolicy } from '../../sync/sync-policy';
import type { AppFrontendBuildManifest } from './server-plugin-build-types';
import type { ZeroServerExtensionMountable } from './server-extensions';
import { resolveAppOwnedPath, resolveAppProjectRoot } from './app-project-root';
import { resolveAppThemeFoundation, type AppThemeFoundation } from './style-foundation';
import { getDeclaredTableSyncMode } from '../../schema/table-sync-metadata';
import type { SeoConfig } from '../../seo';
import { resolveBlogConfig, withBlogProfileDefaults, blogEnabled } from '../../blog/config';
import { resolveBlogContentConfig, type ResolvedBlogContentConfig } from '../../blog/content-config';
import { assertBlogContentDirectoryIsolation } from '../../blog/content-isolation';
import type { BlogConfig, ResolvedBlogConfig } from '../../blog/types';
import { resolveMessagingConfig, type MessagingConfig, type ResolvedMessagingConfig } from '../../messaging/config';
import { resolveWorkersConfig, type WorkersConfig, type ResolvedWorkersConfig } from '../../workers/config';
import { resolveJobsConfig, type JobsConfig, type ResolvedJobsConfig } from '../../jobs/config';
import { assertJobsDirectoryIsolation } from '../../jobs/isolation';
import { assertMessagingDirectoryIsolation } from '../../messaging/isolation';
import { calendarUsesManagedRealm, resolveCalendarConfig, type CalendarConfig, type ResolvedCalendarConfig } from '../../calendar/config';
import { assertCalendarDirectoryIsolation, calendarOtherFeatureRoots } from '../../calendar/isolation';
import { resolveSeoConfig } from '../../seo/runtime';
import type { EphemeralTopicPolicy } from '../../sync/ephemeral-policy';
import type { ObservabilityConfig } from '../../observability/types';
import { resolveManagedLoggingConfig, type ManagedLoggingConfig, type ResolvedManagedLoggingConfig } from '../../logging/logging-managed-config';
import { assertLoggingDirectoryIsolation } from '../../logging/logging-directory-isolation';
import { assertManagedLoggingDurability } from './app-logging-durability';
import { requireSocialOrigin } from '../../auth/auth-social-config';
import { resolveAuthBehaviorConfig } from '../../auth/auth-config';
import { snapshotAuthUserAvatarReadPolicy } from '../../auth/auth-user-avatar-read-policy';
import type {
  AuthBehaviorConfig,
  NormalizedAuthBehaviorConfig,
} from '../../auth/types';
import { parseTokenTTL } from '../../tokens/token-utils';
import type { AppIdentityConfig, EmailConfig } from '../../email/types';
import { resolveAIConfig } from '../../ai/ai-env';
import type { AIService } from '../../ai/ai-service';
import type { AIConfig, ResolvedAIConfig } from '../../ai/ai-types';
import { resolveVectorConfig } from '../../vector/vector-config';
import type { ResolvedVectorConfig, VectorConfig } from '../../vector/vector-types';
import { resolveVectorVisualizationConfig, type VectorVisualizationConfig, type ResolvedVectorVisualizationConfig } from '../../vector/visualization-config';
import type {
  ResourceCrudRoutesConfig,
  ResourceDefinition,
} from '../../resources';
import type { DatabaseAutomationRegistry } from '../../database-automations/database-automations';
import { admitDatabaseRealmAutomations } from '../../databases/database-realm-automation-admission';
import { DatabaseError } from '../../databases/database-error';
import { resolveSQLiteStorageConfig } from '../../persistence/storage-config';
import type { KvServiceConfig } from '../../kv';
import { resolvePdfConfig } from '../../pdf/pdf-config';
import type { PdfConfig, ResolvedPdfConfig } from '../../pdf/pdf-types';
import type { WorkflowRegistry } from '../../workflows/workflow-registry';
import type { WorkflowInteractionAuthority } from '../../workflows/workflow-interaction-authority';
import type { WorkflowService } from '../../workflows/workflow-service';
import {
  assertDatabaseDirectoryIsolation,
  resolveControlDatabasePaths,
} from '../../databases/database-directory-isolation';
import {
  databaseColumnDefinitionAffinity,
  isSupportedDatabaseRowIdentityAffinity,
  isIsolatedDatabaseColumnDefinition,
} from '../../sync/row-identity';
import { tableColumnDeclaresPrimaryKey } from '../../resources/resource-schema';
import {
  resolveRouteAuthMode,
  type RouteAuthMode,
} from '../router/auth-policy';
import { resolveAppDatabaseTopology } from './database-topology-config';
import { resolveAppDataRealm } from './app-data-realm';
import type { DatabaseRealm } from '../../databases/database-realm';
import type {
  AppDatabaseTopologyConfig,
  ResolvedAppDatabaseTopologyConfig,
} from './database-topology-types';
import {
  comparableAuthPathname,
  configuredAuthPathname,
  normalizeConfiguredAuthPath,
} from '../router/auth-navigation';
import {
  resolveSystemDatabaseConfig,
  resolveSystemDatabaseOwnedPaths,
  type SystemDatabaseConfig,
} from './system-database-config';
import {
  resolveAppStorageConfig,
  type AppStorageConfig,
  type ResolvedAppStorageConfig,
} from '../../storage/storage-config';

export type { SystemDatabaseConfig } from './system-database-config';
export type { AppThemeFoundation } from './style-foundation';
export type { CalendarConfig, ResolvedCalendarConfig } from '../../calendar/config';
export type {
  AppStorageConfig,
  ResolvedAppStorageConfig,
  ResolvedStorageStudioConfig,
  ResolvedStorageStudioLimits,
  ResolvedStorageStudioPublicAccess,
  StorageStudioConfig,
  StorageStudioDefaultGrantConfig,
  StorageStudioIsolation,
  StorageStudioLimitsConfig,
  StorageStudioPublicAccessConfig,
} from '../../storage/storage-config';

export type {
  AppDatabaseActorConfig,
  AppDatabaseHotPlacementConfig,
  AppDatabasePlacementConfig,
  AppDatabasePlacementPolicyConfig,
  AppDatabaseTopologyConfig,
  AppMultipleDatabaseTopologyConfig,
  AppSingleDatabaseTopologyConfig,
  AppTenantDataIsolation,
  ResolvedAppDatabaseTopologyConfig,
  ResolvedAppMultipleDatabaseTopologyConfig,
  ResolvedAppSingleDatabaseTopologyConfig,
} from './database-topology-types';

// ─── App Configuration ─────────────────────────────────────────────────────

/** Table input accepted by createApp(). */
export type AppTableInput = TableSchema | {
  serverTable: TableSchema;
  clientTable?: ClientTableDef;
  /** Optional logical websocket-mutation validator for a raw server table. */
  mutationValidator?: SyncTableMutationValidator;
};

/** Action taken when an auto-mode table crosses the row limit. */
export type AutoLazyAction = 'lazy' | 'warn' | 'reject';

/**
 * Per-table sync default override.
 *
 * An explicit `mode` overrides this table's schema/client declaration.
 * `rowLimit`, `action`, and `persist` override the global auto-lazy settings
 * for this table only.
 */
export interface TableSyncDefaultConfig {
  mode?: DeclaredSyncMode;
  rowLimit?: number;
  action?: AutoLazyAction;
  persist?: boolean;
}

/**
 * App-wide loading defaults plus explicit per-table overrides.
 *
 * Defaults are intentionally forgiving: omitted table sync mode means `auto`,
 * and `auto` switches a table to lazy once the row limit is crossed.
 */
export interface SyncDefaultsConfig {
  /** How omitted table sync modes are interpreted. Default: 'auto'. */
  defaultMode?: DeclaredSyncMode;
  /** Global auto-lazy behavior. */
  autoLazy?: {
    /** Row count where auto mode should stop full snapshots. Default: 1000. */
    rowLimit?: number;
    /** Behavior when an auto table crosses rowLimit. Default: 'lazy'. */
    action?: AutoLazyAction;
    /** Persist auto decisions in the managed system database. Default: true. */
    persist?: boolean;
  };
  /** Per-table sync overrides. */
  tables?: Record<string, DeclaredSyncMode | TableSyncDefaultConfig>;
}

/** Sitemap change frequency values accepted by sitemap.xml. */
export type SitemapChangeFrequency =
  | 'always'
  | 'hourly'
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'yearly'
  | 'never';

/** One explicit sitemap entry supplied by app config. */
export interface SitemapEntry {
  href: string;
  lastmod?: string | Date;
  changefreq?: SitemapChangeFrequency;
  priority?: number;
}

/**
 * Automatic sitemap configuration.
 *
 * Static public page routes are discovered from the file router. Use entries
 * only for dynamic pages or deliberate overrides, and exclude for paths that
 * should not appear even when they are public.
 */
export interface SitemapConfig {
  enabled?: boolean;
  path?: string;
  changefreq?: SitemapChangeFrequency;
  priority?: number;
  entries?: readonly SitemapEntry[];
  exclude?: readonly string[];
}

/** App-owned hints for platform doctor checks that cannot be inferred statically. */
export interface AppDoctorConfig {
  /**
   * Non-unique indexes managed by migrations or startup compatibility code.
   * Keys are table names; values are indexed column names.
   */
  indexedFields?: Record<string, readonly string[]>;
}

/** Normalized sitemap config consumed by the router plugin. */
export interface ResolvedSitemapConfig {
  path: string;
  changefreq?: SitemapChangeFrequency;
  priority?: number;
  entries: readonly SitemapEntry[];
  exclude: readonly string[];
}

/** Normalized per-table sync defaults. */
export interface ResolvedTableSyncDefault {
  mode?: DeclaredSyncMode;
  rowLimit: number;
  action: AutoLazyAction;
  persist: boolean;
}

/** Normalized sync defaults with all global values filled in. */
export interface ResolvedSyncDefaults {
  defaultMode: DeclaredSyncMode;
  rowLimit: number;
  action: AutoLazyAction;
  persist: boolean;
  tables: Map<string, ResolvedTableSyncDefault>;
}

/** WebSocket sync authentication policy for full-stack platform apps. */
export type SyncAuthMode = 'required' | 'public';

/** Managed durable-workflow registration for a full-stack app. */
export interface AppWorkflowRegistrationContext {
  /** This app's isolated AI service, or null when the AI layer is disabled. */
  readonly ai: AIService | null;
}

/** Managed durable-workflow registration for a full-stack app. */
export interface AppWorkflowsConfig {
  /** Keep managed Torrent services and recovery, but omit every generic workflow HTTP route when false. Default: true. */
  http?: boolean;
  /**
   * Register handlers and definitions during app composition. Async setup is
   * awaited before crash recovery and service publication.
   */
  register?: (
    registry: WorkflowRegistry,
    context: AppWorkflowRegistrationContext,
  ) => void | Promise<void>;
  /**
   * Observe this app's recovered, published Torrent service.
   *
   * Use this synchronous binding seam for app-local integrations that need
   * both the registry created in `register` and the live service. Throwing
   * aborts workflow publication and rolls startup back.
   */
  onServiceCreated?: (service: WorkflowService) => void;
  /** Maximum shutdown wait for handlers that ignore cancellation. Default: 30s. */
  shutdownGraceMs?: number;
  /** Guardian/app policy adapter for human or agent interaction responders. */
  interactionAuthority?: WorkflowInteractionAuthority;
}

/**
 * Configuration for createApp() — the single entry point for
 * building a full-stack app with the platform.
 */
export interface AppConfig {
  /** Optional private one-off scheduling. Browser-session access only; deferred capabilities remain disabled. */
  calendar?: boolean | CalendarConfig;
  /** Optional durable schedules and actor-preserving Torrent jobs in private Fabric storage. */
  jobs?: boolean | JobsConfig;
  /** Optional registered Bun task processes. Disabled unless configured; never inherits provider environment. */
  workers?: false | WorkersConfig;
  /** Optional current-Guardian messaging with separate private Fabric ownership. */
  messaging?: boolean | MessagingConfig;
  /** Optional Guardian-backed author directory and public profiles. Does not enable a post editor. */
  blog?: boolean | BlogConfig;
  /** Immutable configuration origin for file/build inputs; defaults to the ordinary launch root. */
  projectRoot?: string | URL;
  /** Explicit native declarations in addition to optional directory discovery. */
  serverExtensions?: readonly ZeroServerExtensionMountable[];
  /** Precompiled frontend/content artifact supplied by the normal production build. */
  frontendBuild?: AppFrontendBuildManifest;
  /** Build-generated file-loader references for copied or self-contained public frontend assets. */
  frontendAssetFiles?: Readonly<Record<string, string | URL>>;
  /** Build-generated private plugin file references; these have no public static route. */
  pluginBuildFiles?: Readonly<Record<string, Readonly<Record<string, string | URL>>>>;
  /** App identity used by system UI and platform emails. */
  app?: AppIdentityConfig;

  /** Application database configuration exposed through `zero.db` and `zero.sql`. */
  db: ReactiveDBConfig;

  /**
   * Zero-owned control-plane database. Guardian, platform tokens, and built-in
   * service state use this database and never share the application handle.
   * Defaults to an independent ephemeral database when `db` is ephemeral and
   * to `./data/zero.system.db` otherwise.
   */
  systemDb?: SystemDatabaseConfig;

  /**
   * Optional app-level database topology. Omission preserves the historical
   * single database represented by `db`; multiple mode adds isolated lazy files
   * without changing which database backs existing platform services.
   */
  databaseTopology?: AppDatabaseTopologyConfig;

  /**
   * Optional app-data realm for zero.data named queries and atomic commands.
   * Uses schema-identical app tables; does not run migrations or automations.
   * Tenant-file apps use databaseTopology.realm (both must match if supplied).
   * Omit for built-in CRUD on the single-tenant primary app tables.
   */
  dataRealm?: DatabaseRealm;

  /** Branch-preview dedicated log storage and backend diagnostics. Automatic activity/audit capture is not yet available. */
  logging?: boolean | ManagedLoggingConfig;

  /**
   * Table definitions — accepts ANY of:
   * 1. Raw SQL schema:      `{ todos: { id: 'text primary key', title: 'text not null' } }`
   * 2. defineTable() output: `{ todos: todosTable }` (auto-extracts `.serverTable`)
   * 3. Mixed
   *
   * @example
   * ```ts
   * import { tables } from './lib/schemas';
   * createApp({ db: { mode: ':memory:' }, tables });
   * ```
   */
  tables: Record<string, AppTableInput>;

  /**
   * ReactiveDB functions and AFTER triggers installed on the pinned application
   * database. Fabric realms declare their actor-local automations on the realm
   * itself so every isolated file receives the same admitted registry.
   */
  databaseAutomations?: DatabaseAutomationRegistry;

  /**
   * Auth configuration.
   * - `false` or omitted: no auth (all connections allowed)
   * - `true`: auth with defaults (15m access, 7d refresh)
   * - object: auth with custom TTLs
   */
  auth?: boolean | (AuthBehaviorConfig & {
    accessTokenTTL?: string;
    refreshTokenTTL?: string;
    phoneVerificationAdapter?: import('../../auth/auth-user-contact-types').PhoneVerificationAdapter;
    userAvatarReadPolicy?: import('../../auth/auth-user-avatar-read-policy').AuthUserAvatarReadPolicy;
  });

  /**
   * Durable workflows. Enabled with auth by default. Pass a registration
   * callback for app handlers/definitions, or false to omit the subsystem.
   */
  workflows?: false | AppWorkflowsConfig;

  /**
   * Platform email configuration.
   *
   * `true` enables the default Resend provider. Object config can select a
   * built-in provider or pass a custom EmailProvider. Default: false.
   */
  email?: boolean | EmailConfig;

  /**
   * Platform AI configuration.
   *
   * `true` enables env-based provider auto-detection. Object config can add
   * explicit providers, aliases, and status endpoint options. Default: false.
   */
  ai?: boolean | AIConfig;

  /**
   * Platform vector-store configuration.
   *
   * `true` enables a default local zvec index. Object config can define named
   * indexes, dimensions, metadata filter fields, and storage paths.
   * Default: false.
   */
  vector?: boolean | VectorConfig;
  /** Opt-in authorized ingestion/search visualization; disabled by default. */
  vectorVisualization?: false | VectorVisualizationConfig;

  /**
   * Platform KV/cache configuration.
   *
   * Enabled by default with durable memory-first recovery under `./data/kv`.
   * Set to false to disable. Tests may explicitly pass `{ durability:
   * 'memory' }`, but generated apps should keep the default journal/checkpoint
   * recovery path.
   */
  kv?: boolean | KvServiceConfig;

  /**
   * Browser-grade HTML-to-PDF rendering.
   *
   * `true` enables secure Chromium defaults. Object config controls print
   * defaults, resource policy, limits, and custom renderer adapters. The
   * browser starts lazily on the first render. Default: false.
   */
  pdf?: boolean | PdfConfig;

  /** Enable per-user server-persisted state. Default: false */
  stateSync?: boolean;

  /**
   * WebSocket sync authentication policy.
   *
   * Auth-enabled apps default to `required` and fail closed. Use `public`
   * explicitly only when anonymous sync access is deliberate. Authless apps
   * always use public sync.
   */
  syncAuth?: SyncAuthMode;

  /**
   * Optional sync authorization policy for app-owned tables.
   *
   * Platform-owned tables keep the framework's protective defaults. App rules
   * compose with those defaults using deny-wins semantics.
   */
  syncPolicy?: SyncPolicy;

  /**
   * Authorization policy for app-owned ephemeral collaboration topics.
   *
   * Auth-enabled apps already reserve `presence:<roomId>`, `typing:<roomId>`,
   * and `user:<currentUserId>:<name>`. This policy classifies any additional
   * topic names and must return a server-derived internal namespace.
   */
  ephemeralPolicy?: EphemeralTopicPolicy;

  /**
   * App-owned resource definitions.
   *
   * Resource definitions are validated at startup and later reused by generated
   * CRUD, `/api/data`, sync policy, and doctor integrations.
   */
  resources?: readonly ResourceDefinition[];

  /**
   * Generated CRUD routes for registered resources.
   *
   * Defaults to enabled at `/api/resources`. Set to false when resources are
   * used only for custom routes or future data/sync policy integration.
   */
  resourceRoutes?: boolean | ResourceCrudRoutesConfig;

  /**
   * App-wide loading defaults plus explicit per-table overrides.
   *
   * By default omitted mode is `auto`: startup counts rows, keeps small tables
   * in full sync, and switches oversized tables to lazy sync. An explicit
   * per-table syncDefaults mode wins over schema/client loading intent; that
   * declaration otherwise wins over the app-wide defaultMode.
   */
  syncDefaults?: SyncDefaultsConfig;

  /** Base directory for file storage. Default: '.storage'. */
  storageDir?: string;

  /** Signing and expiry policy for built-in authenticated file storage. */
  storage?: AppStorageConfig;

  /** File-based router app directory. Default: './app' */
  appDir?: string;

  /** Client bundle output directory. Default: './.build' */
  outDir?: string;

  /** Managed CSS defaults to next (the scoped supplement); select legacy explicitly to retain the old build. Does not load fonts. */
  themeFoundation?: AppThemeFoundation;

  /** Generated framework/app glue directory. Default: './.zero/generated' */
  generatedDir?: string;

  /**
   * App-owned Zero/Elysia plugin module directory. Default: './server/plugins'.
   *
   * Modules may export `defineZeroPlugin()` output, raw Elysia plugins, or
   * plugin callbacks. Set to false to disable plugin discovery.
   */
  serverPluginsDir?: string | false;

  /**
   * App-owned Zero middleware module directory. Default: './server/middleware'.
   *
   * Modules may export `defineMiddleware()` output or arrays of middleware.
   * Set to false to disable middleware discovery.
   */
  serverMiddlewareDir?: string | false;

  /**
   * App-owned Zero endpoint module directory. Default: './server/endpoints'.
   *
   * Modules may export `defineEndpoint()` output or arrays of endpoints.
   * Set to false to disable endpoint discovery.
   */
  serverEndpointsDir?: string | false;

  /**
   * App-owned Zero/Elysia route module directory. Default: './server/routes'.
   *
   * Modules may export `defineRouter()` output, raw Elysia plugins, plugin
   * callbacks, or arrays of routes. Set to false to disable route discovery.
   */
  serverRoutesDir?: string | false;

  /**
   * App-owned Zero resource module directory. Default: './server/resources'.
   *
   * Modules may export `defineResource()` output or arrays from default,
   * resource, or resources. Set to false to disable resource discovery.
   */
  serverResourcesDir?: string | false;

  /** Port to listen on. Default: 3000 */
  port?: number;

  /**
   * Run database migrations on startup. Default: true for file-backed DBs.
   * Set to false to skip migrations (e.g., if running `bun run src/migrations/run.ts` separately).
   */
  migrate?: boolean;

  /**
   * Platform observability configuration.
   *
   * Defaults to console logging plus a bounded in-memory event store exposed
   * through the protected `/api/_zero/observability` endpoint.
   */
  observability?: ObservabilityConfig | false;

  /**
   * Paths that don't require authentication (exact + prefix match).
   * Only used by the global protected-by-default auth guard.
   * The default includes the resolved login/registration paths plus account
   * lifecycle pages. An explicitly supplied list remains authoritative.
   */
  publicPaths?: string[];

  /**
   * Auth strategy for page routes when auth is enabled.
   *
   * - `protected-by-default`: all page routes require auth unless publicPaths match.
   * - `explicit`: routes are public unless a page/layout exports config.auth.
   *
   * Default: `protected-by-default` for backwards compatibility.
   */
  routeAuth?: RouteAuthMode;

  /**
   * Automatically serve a sitemap from public static page routes.
   *
   * `true` mounts `/sitemap.xml`. Object config can change the path, default
   * priority/changefreq, add manual dynamic entries, or exclude public paths.
   * Default: false.
   */
  sitemap?: boolean | SitemapConfig;
  /** Opt-in shared metadata/social defaults, canonical URLs, robots and public sitemap discovery. */
  seo?: SeoConfig | false;

  /**
   * Redirect target for unauthenticated users.
   * Default: '/login'
   */
  loginPath?: string;

  /** Registration route used by native-app browser authorization. Default: '/register'. */
  registrationPath?: string;

  /**
   * Fallback destination after login, and for authenticated visits to the
   * login page. A safe `redirect` return path takes precedence. Default: '/'.
   */
  postLoginPath?: string;

  /** App-owned hints for platform doctor checks. */
  doctor?: AppDoctorConfig;
}

/**
 * Define a Zero app config while preserving literal inference.
 *
 * This helper is intentionally runtime-neutral: it returns the same object
 * passed in, and `createApp()` remains responsible for applying defaults and
 * validating cross-feature constraints.
 */
export function defineZeroConfig<const TConfig extends AppConfig>(config: TConfig): TConfig {
  return config;
}

// ─── Internal ──────────────────────────────────────────────────────────────

/** Resolved config with defaults filled in. */
export interface ResolvedConfig {
  readonly calendar: ResolvedCalendarConfig | false;
  readonly jobs: ResolvedJobsConfig | false;
  readonly workers: ResolvedWorkersConfig | false;
  readonly messaging: ResolvedMessagingConfig | false;
  blog: ResolvedBlogConfig;
  readonly blogContent: ResolvedBlogContentConfig | false;
  readonly projectRoot: string;
  readonly serverExtensions: readonly ZeroServerExtensionMountable[];
  readonly frontendBuild?: AppFrontendBuildManifest;
  readonly frontendAssetFiles: Readonly<Record<string, string | URL>>;
  readonly pluginBuildFiles: Readonly<Record<string, Readonly<Record<string, string | URL>>>>;
  app: AppIdentityConfig;
  db: ReactiveDBConfig;
  systemDb: ReactiveDBConfig;
  databaseTopology: ResolvedAppDatabaseTopologyConfig;
  dataRealm?: DatabaseRealm;
  logging: ResolvedManagedLoggingConfig | false;
  tables: Record<string, TableSchema>;
  /** Schema-admitted functions/triggers for the pinned application database. */
  databaseAutomations?: DatabaseAutomationRegistry;
  /** Server-only logical validators used by websocket mutation handling. */
  mutationValidators: Record<string, SyncTableMutationValidator>;
  auth: false | (AuthBehaviorConfig & { accessTokenTTL?: string; refreshTokenTTL?: string;
    phoneVerificationAdapter?: import('../../auth/auth-user-contact-types').PhoneVerificationAdapter;
    userAvatarReadPolicy?: import('../../auth/auth-user-avatar-read-policy').AuthUserAvatarReadPolicy });
  workflows: false | AppWorkflowsConfig;
  email: false | EmailConfig;
  ai: false | ResolvedAIConfig;
  vector: false | ResolvedVectorConfig;
  vectorVisualization: false | ResolvedVectorVisualizationConfig;
  kv: false | KvServiceConfig;
  pdf: false | ResolvedPdfConfig;
  stateSync: boolean;
  syncAuth: SyncAuthMode;
  /** Whether an auth-enabled app inherited the secure required-sync default. */
  syncAuthDefaulted: boolean;
  syncPolicy?: SyncPolicy;
  ephemeralPolicy?: EphemeralTopicPolicy;
  resources: readonly ResourceDefinition[];
  resourceRoutes: false | ResourceCrudRoutesConfig;
  storageDir: string;
  storage: ResolvedAppStorageConfig;
  appDir: string;
  outDir: string;
  themeFoundation: AppThemeFoundation;
  generatedDir: string;
  serverPluginsDir: string | false;
  serverMiddlewareDir: string | false;
  serverEndpointsDir: string | false;
  serverRoutesDir: string | false;
  serverResourcesDir: string | false;
  port: number;
  migrate: boolean;
  observability?: ObservabilityConfig | false;
  publicPaths: string[];
  routeAuth: RouteAuthMode;
  sitemap: false | ResolvedSitemapConfig;
  seo: false | SeoConfig;
  loginPath: string;
  registrationPath: string;
  postLoginPath: string;
  doctor: AppDoctorConfig;
  /** Table names with lazy sync mode — auto-registered for /api/data queries. */
  lazyTables: Set<string>;
  /** Table names that may be included in websocket snapshot payloads. */
  snapshotTables: Set<string>;
  /** Declared table sync mode before startup auto-resolution. */
  declaredSyncModes: Map<string, DeclaredSyncMode>;
  /** Resolved table sync modes injected into browser AppProvider config. */
  resolvedSyncModes: Record<string, SyncMode>;
  /** Normalized sync default policy. */
  syncDefaults: ResolvedSyncDefaults;
  /** Column names per table — used for SQL injection prevention in data queries. */
  tableColumns: Map<string, string[]>;
}

export function resolveConfig(
  config: AppConfig,
  env?: Record<string, string | undefined>
): ResolvedConfig {
  const themeFoundation = resolveAppThemeFoundation(config.themeFoundation);
  const projectRoot = resolveAppProjectRoot(config);
  const logging = resolveManagedLoggingConfig(config.logging, projectRoot);
  const inputAuth = config.auth === undefined && (blogEnabled(config.blog) || config.messaging !== undefined && config.messaging !== false || config.workers !== undefined && config.workers !== false || config.jobs !== undefined && config.jobs !== false || config.calendar !== undefined && config.calendar !== false) ? true : config.auth;
  const originalAuth = inputAuth === true
    ? {}
    : inputAuth === false || inputAuth === undefined
      ? false
      : inputAuth;
  // Validate the authored shape before defaults or a spread can turn it into a plain object.
  if (originalAuth !== false) validateAuthObject(originalAuth);
  const authoredAuth: ResolvedConfig['auth'] = originalAuth === false ? false : withBlogProfileDefaults(originalAuth, config.blog);
  const auth = authoredAuth === false ? false : { ...authoredAuth,
    ...(authoredAuth.userAvatarReadPolicy === undefined ? {} : {
      userAvatarReadPolicy: snapshotAuthUserAvatarReadPolicy(authoredAuth.userAvatarReadPolicy),
    }),
  };
  const authBehavior = auth === false ? null : validateAppAuthConfig(auth);
  if (authBehavior?.social) requireSocialOrigin(config.app?.publicUrl);
  const blog = resolveBlogConfig(config.blog, authBehavior);
  const blogContent = blog.enabled ? resolveBlogContentConfig(blog.content, projectRoot) : false;
  const messaging = resolveMessagingConfig(config.messaging, projectRoot, authBehavior);
  const calendar = resolveCalendarConfig(config.calendar, projectRoot, authBehavior);
  const workers = resolveWorkersConfig(config.workers, projectRoot, authBehavior);
  if (logging) for (const permission of Object.values(logging.access)) {
    if (permission && (!authBehavior || !Object.hasOwn(authBehavior.authorization.permissions, permission))) {
      throw new Error('[app] logging permissions must be declared in Guardian authorization.permissions.');
    }
  }
  const workflows = config.workflows === false || auth === false
    ? false
    : config.workflows ?? {};
  const managedCalendar = calendarUsesManagedRealm(calendar);
  if (managedCalendar && (!config.jobs || workflows === false)) throw new Error('[calendar] Calendar automation requires Jobs and Torrent.');
  if (calendar && calendar.prepareExisting && config.migrate !== true) throw new Error('[calendar] Explicit existing-owner preparation requires migrate: true.');
  const jobs = resolveJobsConfig(config.jobs, projectRoot, authBehavior, workflows !== false);
  const email = config.email === true
    ? {}
    : config.email === false || config.email === undefined
      ? false
      : config.email;
  if (calendar && calendar.reminders && calendar.reminders.rules.some(rule => rule.channel === 'email')
    && (!email || typeof email.provider === 'string' && ['memory', 'console', 'noop'].includes(email.provider))) {
    throw new Error('[calendar] Email reminders require an enabled delivery provider.');
  }
  const ai = resolveAIConfig(config.ai, env);
  if (messaging && (Object.keys(messaging.assistants).length > 0 || messaging.notifications) && workflows === false) throw new Error('[messaging] Assistant and notification jobs require Torrent workflows.');
  if (messaging && Object.keys(messaging.assistants).length > 0 && ai === false) throw new Error('[messaging] An assistant requires the configured Zero AI service.');
  const vector = resolveVectorConfig(config.vector, env);
  const vectorVisualization = resolveVectorVisualizationConfig(config.vectorVisualization, vector, auth !== false, ai !== false);
  if (vectorVisualization !== false) for (const policy of Object.values(vectorVisualization.indexes)) {
    for (const permission of [policy.searchPermission, policy.ingestPermission]) if (permission !== undefined && !Object.hasOwn(authBehavior!.authorization.permissions, permission)) {
      throw new Error('[app] vectorVisualization permissions must be declared in Guardian authorization.permissions.');
    }
  }
  const kv = resolveKvConfig(config.kv);
  const pdf = resolvePdfConfig(config.pdf, env);
  const storage = resolveAppStorageConfig(config.storage, env);
  if (storage.cloud) {
    if (!authBehavior) throw new Error('[app] storage.cloud requires Guardian authentication.');
    const multi = authBehavior.tenancy.mode === 'multi';
    if (storage.cloud.rules.some((rule) => Boolean(rule.tenantId) !== multi)) {
      throw new Error(multi
        ? '[app] Every storage.cloud drive placement requires tenantId in multi-tenant mode.'
        : '[app] Omit tenantId from storage.cloud drive placements in single-tenant mode.');
    }
  }
  const stateSync = config.stateSync ?? false;
  const syncAuth = config.syncAuth ?? (auth === false ? 'public' : 'required');
  const syncAuthDefaulted = auth !== false && config.syncAuth === undefined;
  const routeAuth = resolveRouteAuthMode(config.routeAuth, auth !== false);
  const seo = resolveSeoConfig(config.seo, config.app?.publicUrl);
  const sitemap = resolveSitemapConfig(config.sitemap ?? (seo !== false && !!config.app?.publicUrl));
  const loginPath = normalizeConfiguredAuthPath(
    config.loginPath ?? '/login',
    'loginPath',
  );
  const registrationPath = normalizeConfiguredAuthPath(
    config.registrationPath ?? '/register',
    'registrationPath',
  );
  const postLoginPath = normalizeConfiguredAuthPath(
    config.postLoginPath ?? '/',
    'postLoginPath',
  );
  if (
    config.postLoginPath !== undefined
    &&
    comparableAuthPathname(configuredAuthPathname(postLoginPath, 'postLoginPath'))
    === comparableAuthPathname(configuredAuthPathname(loginPath, 'loginPath'))
  ) {
    throw new Error('[app] postLoginPath must not resolve to loginPath.');
  }
  const publicPaths = config.publicPaths ?? defaultPublicPaths(
    loginPath,
    registrationPath,
    auth
  );

  if (stateSync && auth === false) {
    throw new Error('[app] stateSync requires auth: true because server state is keyed by authenticated user.');
  }
  if (auth === false && syncAuth === 'required') {
    throw new Error('[app] syncAuth: \'required\' requires auth: true.');
  }
  if (auth === false && config.workflows !== undefined && config.workflows !== false) {
    throw new Error('[app] workflows require auth: true.');
  }

  const syncDefaults = normalizeSyncDefaults(config.syncDefaults);

  // Normalize tables: accept defineTable() output alongside raw TableSchema.
  const normalized: Record<string, TableSchema> = {};
  const mutationValidators: Record<string, SyncTableMutationValidator> = {};
  for (const [name, def] of Object.entries(config.tables)) {
    const wrapped = 'serverTable' in def
      ? def as Exclude<AppTableInput, TableSchema>
      : undefined;
    const serverTable = wrapped?.serverTable ?? def as TableSchema;
    normalized[name] = serverTable;

    const validator = wrapped?.mutationValidator
      ?? serverTable[SYNC_TABLE_MUTATION_VALIDATOR];
    if (validator) mutationValidators[name] = validator;
  }
  assertSupportedAppTableRowIdentities(normalized);

  const databaseAutomations = admitDatabaseRealmAutomations(
    config.databaseAutomations,
    normalized,
  );

  const databaseTopology = resolveAppDatabaseTopology(
    config.databaseTopology,
    authBehavior?.tenancy.mode ?? 'single',
    normalized,
  );
  const systemDb = resolveSystemDatabaseConfig(config.db, config.systemDb);
  const dataRealm = resolveAppDataRealm(config.dataRealm, normalized, databaseTopology);
  const durableDatabaseAutomations = registryHasDurableFunctions(databaseAutomations)
    || (databaseTopology.mode === 'multiple'
      && registryHasDurableFunctions(databaseTopology.realm.automations));
  const systemDatabaseMode = systemDb.sqlite?.mode
    ?? resolveSQLiteStorageConfig(systemDb).mode;
  if (durableDatabaseAutomations && systemDatabaseMode === 'ephemeral') {
    throw new DatabaseError(
      'DATABASE_CONFIG_INVALID',
      'Durable database functions require a crash-durable system database for source recovery.',
      {
        retryable: false,
        outcome: 'not-started',
        details: { component: 'database-automations' },
      },
    );
  }
  const storageDir = config.storageDir ?? '.storage';
  assertManagedLoggingDurability({ logging, auth: config.auth === false ? false : {}, db: config.db, systemDb, databaseTopology });
  const outDir = resolveAppOwnedPath(projectRoot, config.outDir ?? './.build');
  const generatedDir = resolveAppOwnedPath(projectRoot, config.generatedDir ?? './.zero/generated');
  const appDir = resolveAppOwnedPath(projectRoot, config.appDir ?? './app');
  if (calendar) assertCalendarDirectoryIsolation({ rootDirectory: calendar.rootDirectory, outDir, storageDir, generatedDir, appDir,
    controlDatabasePaths: [...resolveControlDatabasePaths(config.db), ...resolveSystemDatabaseOwnedPaths(systemDb)],
    featureRoots: calendarOtherFeatureRoots(projectRoot, [logging && logging.rootDirectory, blogContent && blogContent.rootDirectory, messaging && messaging.rootDirectory, jobs && jobs.rootDirectory]),
    ...(databaseTopology.mode === 'multiple' ? { applicationFabricRoot: databaseTopology.rootDirectory } : {}),
  });
  if (jobs) assertJobsDirectoryIsolation({ rootDirectory: jobs.rootDirectory, outDir, storageDir, generatedDir, appDir,
    controlDatabasePaths: [...resolveControlDatabasePaths(config.db), ...resolveSystemDatabaseOwnedPaths(systemDb)],
    featureRoots: [logging && logging.rootDirectory, blogContent && blogContent.rootDirectory, messaging && messaging.rootDirectory].filter((root): root is string => typeof root === 'string'),
    ...(databaseTopology.mode === 'multiple' ? { applicationFabricRoot: databaseTopology.rootDirectory } : {}),
  });
  if (messaging) assertMessagingDirectoryIsolation({ rootDirectory: messaging.rootDirectory, outDir, storageDir, generatedDir, appDir,
    controlDatabasePaths: [...resolveControlDatabasePaths(config.db), ...resolveSystemDatabaseOwnedPaths(systemDb)],
    ...(logging ? { loggingRoot: logging.rootDirectory } : {}), ...(blogContent ? { blogRoot: blogContent.rootDirectory } : {}),
    ...(databaseTopology.mode === 'multiple' ? { applicationFabricRoot: databaseTopology.rootDirectory } : {}),
  });
  if (blogContent) assertBlogContentDirectoryIsolation({
    rootDirectory: blogContent.rootDirectory, outDir, storageDir, generatedDir, appDir,
    controlDatabasePaths: [...resolveControlDatabasePaths(config.db), ...resolveSystemDatabaseOwnedPaths(systemDb)],
    ...(logging ? { loggingRoot: logging.rootDirectory } : {}),
    ...(databaseTopology.mode === 'multiple' ? { applicationFabricRoot: databaseTopology.rootDirectory } : {}),
  });
  if (logging) assertLoggingDirectoryIsolation({
    rootDirectory: logging.rootDirectory, outDir, storageDir, generatedDir, appDir,
    controlDatabasePaths: [...resolveControlDatabasePaths(config.db), ...resolveSystemDatabaseOwnedPaths(systemDb)],
    ...(databaseTopology.mode === 'multiple' ? { applicationFabricRoot: databaseTopology.rootDirectory } : {}),
  });
  if (databaseTopology.mode === 'multiple') {
    assertDatabaseDirectoryIsolation({
      rootDirectory: databaseTopology.rootDirectory,
      outDir,
      storageDir,
      controlDatabasePaths: [
        ...resolveControlDatabasePaths(config.db),
        ...resolveSystemDatabaseOwnedPaths(systemDb),
      ],
    });
  }

  // Preserve declared modes so startup can resolve omitted/auto modes with DB row counts.
  const declaredSyncModes = new Map<string, DeclaredSyncMode>();
  for (const [name, def] of Object.entries(config.tables)) {
    const tableDefault = syncDefaults.tables.get(name);
    const explicitConfigMode = tableDefault?.mode;
    const schemaMode = getClientTableSyncMode(def);
    declaredSyncModes.set(name, explicitConfigMode ?? schemaMode ?? syncDefaults.defaultMode);
  }

  // Seed explicit lazy/full tables before startup resolution. Auto tables are
  // finalized by resolveTableSyncModes() once the ReactiveDB tables exist.
  const lazyTables = new Set<string>();
  const snapshotTables = new Set<string>();
  for (const [name, def] of Object.entries(config.tables)) {
    const mode = declaredSyncModes.get(name);
    if (mode === 'lazy') {
      lazyTables.add(name);
    } else if (mode === 'full') {
      snapshotTables.add(name);
    }
  }

  // Derive column names per table from normalized schemas (keys of TableSchema)
  const tableColumns = new Map<string, string[]>();
  for (const [name, schema] of Object.entries(normalized)) {
    tableColumns.set(name, getTableColumnNames(schema));
  }

  return {
    projectRoot,
    serverExtensions: Object.freeze([...(config.serverExtensions ?? [])]),
    ...(config.frontendBuild ? { frontendBuild: config.frontendBuild } : {}),
    frontendAssetFiles: Object.freeze({ ...(config.frontendAssetFiles ?? {}) }),
    pluginBuildFiles: Object.freeze(Object.fromEntries(Object.entries(config.pluginBuildFiles ?? {}).map(([name, files]) => [name, Object.freeze({ ...files })]))),
    app: config.app ?? {},
    db: config.db,
    systemDb,
    databaseTopology,
    ...(dataRealm === undefined ? {} : { dataRealm }),
    logging,
    blog,
    blogContent,
    messaging,
    calendar,
    workers,
    jobs,
    tables: normalized,
    ...(databaseAutomations === undefined ? {} : { databaseAutomations }),
    mutationValidators,
    auth,
    workflows,
    email,
    ai,
    vector,
    vectorVisualization,
    kv,
    pdf,
    stateSync,
    syncAuth,
    syncAuthDefaulted,
    syncPolicy: config.syncPolicy,
    ephemeralPolicy: config.ephemeralPolicy,
    resources: config.resources ?? [],
    resourceRoutes: config.resourceRoutes === false
      ? false
      : config.resourceRoutes === true || config.resourceRoutes === undefined
        ? {}
        : config.resourceRoutes,
    syncDefaults,
    storageDir,
    storage,
    appDir,
    outDir: resolveAppOwnedPath(projectRoot, outDir),
    themeFoundation,
    generatedDir,
    serverPluginsDir: config.serverPluginsDir === false ? false : resolveAppOwnedPath(projectRoot, config.serverPluginsDir ?? './server/plugins'),
    serverMiddlewareDir: config.serverMiddlewareDir === false ? false : resolveAppOwnedPath(projectRoot, config.serverMiddlewareDir ?? './server/middleware'),
    serverEndpointsDir: config.serverEndpointsDir === false ? false : resolveAppOwnedPath(projectRoot, config.serverEndpointsDir ?? './server/endpoints'),
    serverRoutesDir: config.serverRoutesDir === false ? false : resolveAppOwnedPath(projectRoot, config.serverRoutesDir ?? './server/routes'),
    serverResourcesDir: config.serverResourcesDir === false ? false : resolveAppOwnedPath(projectRoot, config.serverResourcesDir ?? './server/resources'),
    port: config.port ?? 3000,
    migrate: config.migrate ?? true,
    observability: config.observability,
    publicPaths,
    routeAuth,
    sitemap,
    seo,
    loginPath,
    registrationPath,
    postLoginPath,
    doctor: config.doctor ?? {},
    lazyTables,
    snapshotTables,
    declaredSyncModes,
    resolvedSyncModes: {},
    tableColumns,
  };
}

function registryHasDurableFunctions(
  registry: DatabaseAutomationRegistry | undefined,
): boolean {
  return registry?.listFunctions().some(({ mode }) => mode === 'durable') ?? false;
}

function validateAuthObject(config: unknown): void {
  if (
    config === null
    || typeof config !== 'object'
    || Array.isArray(config)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(config))
  ) {
    throw new Error('[auth] Auth config must be an object.');
  }
}

/** Validate behavior and app-only token fields before config reaches startup. */
function validateAppAuthConfig(
  config: AuthBehaviorConfig & {
    accessTokenTTL?: string;
    refreshTokenTTL?: string;
    phoneVerificationAdapter?: import('../../auth/auth-user-contact-types').PhoneVerificationAdapter;
    userAvatarReadPolicy?: import('../../auth/auth-user-avatar-read-policy').AuthUserAvatarReadPolicy;
  },
): NormalizedAuthBehaviorConfig {
  const {
    accessTokenTTL,
    refreshTokenTTL,
    phoneVerificationAdapter,
    userAvatarReadPolicy,
    ...behavior
  } = config;
  const normalized = resolveAuthBehaviorConfig(behavior);
  snapshotAuthUserAvatarReadPolicy(userAvatarReadPolicy);
  if (phoneVerificationAdapter !== undefined && (!phoneVerificationAdapter || typeof phoneVerificationAdapter !== 'object'
    || typeof phoneVerificationAdapter.id !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(phoneVerificationAdapter.id)
    || typeof phoneVerificationAdapter.isReady !== 'function' || typeof phoneVerificationAdapter.start !== 'function'
    || typeof phoneVerificationAdapter.verify !== 'function'
    || phoneVerificationAdapter.cancel !== undefined && typeof phoneVerificationAdapter.cancel !== 'function')) {
    throw new Error('[auth] phoneVerificationAdapter must implement the trusted phone verification contract.');
  }
  validateAuthTokenTTL(accessTokenTTL, 'accessTokenTTL');
  validateAuthTokenTTL(refreshTokenTTL, 'refreshTokenTTL');
  return normalized;
}

function validateAuthTokenTTL(value: unknown, field: string): void {
  if (value === undefined) return;
  if (typeof value !== 'string') {
    throw new Error(`[auth] ${field} must be a duration string.`);
  }
  parseTokenTTL(value, field);
}

function defaultPublicPaths(
  loginPath: string,
  registrationPath: string,
  auth: false | AuthBehaviorConfig
): string[] {
  const account = auth === false ? undefined : auth.account;
  const accountEmails = auth === false ? undefined : auth.accountEmails;
  const profile = auth === false ? undefined : auth.userProfile;

  return [...new Set([
    authRoutePathname(loginPath, '/login', 'loginPath'),
    authRoutePathname(registrationPath, '/register', 'registrationPath'),
    '/forgot-password',
    authRoutePathname(
      accountEmails?.resetPath,
      '/reset-password',
      'accountEmails.resetPath'
    ),
    authRoutePathname(
      accountEmails?.setupPath,
      '/setup-password',
      'accountEmails.setupPath'
    ),
    authRoutePathname(
      account?.emailVerificationPath,
      '/verify-email',
      'account.emailVerificationPath'
    ),
    ...(profile?.enabled !== false && profile?.contacts?.enabled ? [authRoutePathname(
      profile.contacts.verificationPath, '/verify-contact', 'userProfile.contacts.verificationPath'
    )] : []),
    ...(profile?.enabled !== false && profile?.completion?.enabled ? ['/complete-profile'] : []),
  ])];
}

function authRoutePathname(
  value: string | undefined,
  fallback: string,
  label: string
): string {
  return configuredAuthPathname(value?.trim() || fallback, label);
}

/** Normalize sitemap config while keeping the feature opt-in. */
function resolveSitemapConfig(config: AppConfig['sitemap']): false | ResolvedSitemapConfig {
  if (config === undefined || config === false) return false;
  const explicit = config === true ? {} : config;
  if (explicit.enabled === false) return false;

  return {
    path: normalizeSitemapPath(explicit.path),
    changefreq: explicit.changefreq,
    priority: explicit.priority,
    entries: explicit.entries ?? [],
    exclude: explicit.exclude ?? [],
  };
}

function normalizeSitemapPath(path: string | undefined): string {
  if (!path) return '/sitemap.xml';
  return path.startsWith('/') ? path : `/${path}`;
}

/** Normalize app KV config while keeping the default durable, not ephemeral. */
function resolveKvConfig(config: AppConfig['kv']): false | KvServiceConfig {
  if (config === false) return false;
  const explicit = config === true || config === undefined ? {} : config;
  return {
    baseDir: './data/kv',
    durability: 'everysec',
    ...explicit,
  };
}

/** Return real SQL column names from a table schema, excluding metadata keys. */
function getTableColumnNames(schema: TableSchema): string[] {
  return Object.entries(schema)
    .filter(([key, value]) => key !== '_identity' && typeof value === 'string')
    .map(([key]) => key);
}

/** Reject app schemas whose row identity cannot cross Sync losslessly. */
function assertSupportedAppTableRowIdentities(
  tables: Readonly<Record<string, TableSchema>>,
): void {
  for (const [table, schema] of Object.entries(tables)) {
    for (const [column, definition] of Object.entries(schema)) {
      if (column === '_identity' || typeof definition !== 'string') continue;
      if (!isIsolatedDatabaseColumnDefinition(definition)) {
        throw new Error(
          `[app] Table "${table}" column "${column}" must describe exactly one isolated SQL column.`,
        );
      }
    }
    const primaryKeys = Object.keys(schema).filter((column) =>
      tableColumnDeclaresPrimaryKey(schema, column));
    if (primaryKeys.length !== 1) {
      throw new Error(
        `[app] Table "${table}" must declare exactly one primary-key column.`,
      );
    }
    const primaryKey = primaryKeys[0]!;
    const affinity = databaseColumnDefinitionAffinity(schema[primaryKey]);
    if (isSupportedDatabaseRowIdentityAffinity(affinity)) continue;
    throw new Error(
      `[app] Table "${table}" primary key "${primaryKey}" must declare `
      + `TEXT or INTEGER affinity; received ${affinity}.`,
    );
  }
}

/**
 * Normalize sync default options so downstream startup logic can resolve table
 * modes without repeatedly applying fallback values.
 */
function normalizeSyncDefaults(config?: SyncDefaultsConfig): ResolvedSyncDefaults {
  const rowLimit = normalizeRowLimit(config?.autoLazy?.rowLimit, 1000);
  const action = config?.autoLazy?.action ?? 'lazy';
  const persist = config?.autoLazy?.persist ?? true;
  const tables = new Map<string, ResolvedTableSyncDefault>();

  for (const [table, value] of Object.entries(config?.tables ?? {})) {
    if (typeof value === 'string') {
      tables.set(table, { mode: value, rowLimit, action, persist });
    } else {
      tables.set(table, {
        mode: value.mode,
        rowLimit: normalizeRowLimit(value.rowLimit, rowLimit),
        action: value.action ?? action,
        persist: value.persist ?? persist,
      });
    }
  }

  return {
    defaultMode: config?.defaultMode ?? 'auto',
    rowLimit,
    action,
    persist,
    tables,
  };
}

/** Return a safe positive integer row limit. */
function normalizeRowLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.floor(value);
}

/** Read shared declaration intent without treating loading metadata as SQL columns. */
function getClientTableSyncMode(def: AppTableInput): DeclaredSyncMode | undefined {
  if (def && typeof def === 'object') {
    const serverTable = 'serverTable' in def && def.serverTable && typeof def.serverTable === 'object'
      ? def.serverTable : def;
    let declaredMode: DeclaredSyncMode | undefined;
    try {
      // Validate present server metadata even when a wrapper or syncDefaults
      // supplies the effective mode. Invalid declarations are not fallbacks.
      declaredMode = getDeclaredTableSyncMode(serverTable);
    } catch (cause) {
      throw new DatabaseError(
        'DATABASE_CONFIG_INVALID',
        'Application table declares invalid framework sync metadata.',
        { cause, retryable: false, outcome: 'not-started' },
      );
    }
    const clientTable = (def as { clientTable?: unknown }).clientTable;
    if (clientTable && typeof clientTable === 'object') {
      const mode = (clientTable as ClientTableDef)._sync;
      if (mode !== undefined) return mode;
    }
    return declaredMode;
  }
  return undefined;
}
