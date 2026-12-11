import type { SchedulerService } from '../scheduler/scheduler-service';
import type { WorkerService } from '../workers/service';
import type { JobsService } from '../jobs/service';
import type { CalendarService } from '../calendar/service';
import type { NotificationService } from '../notifications/notification-service';
import type { RoomService } from '../rooms/room-service';
import type { KvService } from '../kv/kv-service';
import type { AIService } from '../ai/ai-service';
import type { VectorService } from '../vector/vector-service';
import type { PdfService } from '../pdf/pdf-service';
import type { PlatformTokenService } from '../tokens/token-service';
import type { PlatformTokenStore } from '../tokens/token-store';
import type { ResourceRegistry } from '../resources/resource-registry';
import type { WorkflowRegistry } from '../workflows/workflow-registry';
import type { WorkflowService } from '../workflows/workflow-service';
import type { ReactiveDB } from '../sync/reactive-db';
import type { PlatformSQLiteService } from '../persistence/storage-types';
import type { DatabaseManager } from '../databases/database-manager';
import type { UserStore } from '../auth/user-store';
import type { TokenService } from '../auth/token-service';
import type { EmailRuntime } from '../email/types';
import type { PlatformObservabilityRuntime } from '../observability/types';
import type { StorageService } from '../storage/storage-service';
import type { StorageStudioService } from '../storage/storage-studio-service';
import type { TenancyService } from '../auth/tenancy';
import type { AuthSessionService } from '../auth/auth-session-service';
import type { AuthorizationKernel } from '../auth/authorization-kernel';
import type { AuthorizationRoleService } from '../auth/authorization-role-service';
import type { AuthAuditService } from '../auth/auth-audit-service';
import type { AuthApiKeyService } from '../auth/auth-api-key-service';
import type { AuthRequestCredentialResolver } from '../auth/auth-api-key-types';
import type { LoggingRuntime } from '../logging/logging-runtime';
import type { AuthorityCommitCoordinator } from '../databases/authority-commit-coordinator';
import type { DatabaseActorAuthorityContext } from '../databases/database-actor-authority-context';
import { createZeroRuntimeServiceKey } from './zero-app-runtime';

export const ZERO_SYNC_DB = createZeroRuntimeServiceKey<ReactiveDB>(
  'Application reactive database',
);
/** Internal coalesced admission invalidation for canonical membership outside the main Sync database. */
export const ZERO_SYNC_PRIVATE_MEMBERSHIP_CHANGED = createZeroRuntimeServiceKey<() => void>('Private membership Sync revalidation');
/** Internal app-local pool capability. A service must separately prove current membership before use. */
export const ZERO_SYNC_EPHEMERAL_CHANNEL = createZeroRuntimeServiceKey<import('../sync/ephemeral-channel').EphemeralChannel>('Native app ephemeral channel');

export const ZERO_SQLITE_SERVICE = createZeroRuntimeServiceKey<PlatformSQLiteService>(
  'Application SQLite service',
);

export const ZERO_SYSTEM_DB = createZeroRuntimeServiceKey<ReactiveDB>(
  'System reactive database',
);

export const ZERO_SYSTEM_SQLITE_SERVICE = createZeroRuntimeServiceKey<PlatformSQLiteService>(
  'System SQLite service',
);

export const ZERO_DATABASE_MANAGER = createZeroRuntimeServiceKey<DatabaseManager>(
  'Database manager',
);
/** Internal shared final-edge authority for separately managed private Fabric services. Never exposed to request facades. */
export const ZERO_DATABASE_COMMIT_AUTHORITY = createZeroRuntimeServiceKey<Readonly<{
  coordinator: AuthorityCommitCoordinator;
  actorContext: DatabaseActorAuthorityContext | null;
}>>('Managed database commit authority');

/** App-local trusted backend only. Never projected to declarative tools or public routes. */
export const ZERO_NATIVE_SESSION_ADMINISTRATION = createZeroRuntimeServiceKey<import('../auth/oidc/native-authorization-service').NativeSessionAdministration>('Native session administration');
export const ZERO_ASSISTED_DEVICE_ISSUER = createZeroRuntimeServiceKey<import('../auth/oidc/assisted-device-grant').AssistedDeviceIssuer>('Assisted device enrollment issuer');
export const ZERO_AUTH_STORE = createZeroRuntimeServiceKey<UserStore>('Auth user store');
export const ZERO_AUTH_TOKEN_SERVICE = createZeroRuntimeServiceKey<TokenService>(
  'Auth token service',
);
export const ZERO_AUTH_API_KEY_SERVICE = createZeroRuntimeServiceKey<AuthApiKeyService>(
  'Guardian API key service',
);
export const ZERO_AUTH_REQUEST_CREDENTIAL_RESOLVER =
  createZeroRuntimeServiceKey<AuthRequestCredentialResolver>(
    'Guardian request credential resolver',
  );
export const ZERO_AUTH_TENANCY_SERVICE = createZeroRuntimeServiceKey<TenancyService>(
  'Auth tenancy service',
);
export const ZERO_AUTH_SESSION_SERVICE = createZeroRuntimeServiceKey<AuthSessionService>(
  'Auth durable session service',
);
export const ZERO_AUTHORIZATION_KERNEL = createZeroRuntimeServiceKey<AuthorizationKernel>(
  'Auth authorization kernel',
);
export const ZERO_AUTHORIZATION_ROLE_SERVICE =
  createZeroRuntimeServiceKey<AuthorizationRoleService>(
    'Auth advanced role service',
  );
export const ZERO_AUTH_AUDIT_SERVICE = createZeroRuntimeServiceKey<AuthAuditService>(
  'Auth control-plane audit service',
);
export const ZERO_EMAIL_RUNTIME = createZeroRuntimeServiceKey<EmailRuntime>('Email runtime');
export const ZERO_OBSERVABILITY_RUNTIME =
  createZeroRuntimeServiceKey<PlatformObservabilityRuntime>('Observability runtime');
/** Private lifecycle-owned logging plane. Request authorization is not implied by this key. */
export const ZERO_LOGGING_RUNTIME = createZeroRuntimeServiceKey<LoggingRuntime>('Logging runtime');

/** App-local Scheduler service installed by the managed scheduler plugin. */
export const ZERO_SCHEDULER_SERVICE = createZeroRuntimeServiceKey<SchedulerService>(
  'Scheduler service',
);
/** Private app-local process/pool owner. Requests receive a live authority-bound task facade. */
export const ZERO_WORKER_SERVICE = createZeroRuntimeServiceKey<WorkerService>('Worker service');
/** Private durable admission/dispatch owner. Never expose the owner to a request or activity. */
export const ZERO_JOBS_SERVICE = createZeroRuntimeServiceKey<JobsService>('Jobs service');
/** Private lifecycle/setup owner. Only admitted browser requests receive the current-authority calendar facade. */
export const ZERO_CALENDAR_SERVICE = createZeroRuntimeServiceKey<CalendarService>('Calendar service');

export const ZERO_NOTIFICATION_SERVICE = createZeroRuntimeServiceKey<NotificationService>(
  'Notification service',
);

export const ZERO_ROOM_SERVICE = createZeroRuntimeServiceKey<RoomService>(
  'Room service',
);

export const ZERO_KV_SERVICE = createZeroRuntimeServiceKey<KvService>(
  'KV service',
);

export const ZERO_AI_SERVICE = createZeroRuntimeServiceKey<AIService>('AI service');
export const ZERO_VECTOR_SERVICE = createZeroRuntimeServiceKey<VectorService>('Vector service');
export const ZERO_PDF_SERVICE = createZeroRuntimeServiceKey<PdfService>('PDF service');
export const ZERO_PLATFORM_TOKEN_SERVICE = createZeroRuntimeServiceKey<PlatformTokenService>(
  'Platform token service',
);
export const ZERO_PLATFORM_TOKEN_STORE = createZeroRuntimeServiceKey<PlatformTokenStore>(
  'Platform token store',
);
export const ZERO_RESOURCE_REGISTRY = createZeroRuntimeServiceKey<ResourceRegistry>(
  'Resource registry',
);

export const ZERO_WORKFLOW_REGISTRY = createZeroRuntimeServiceKey<WorkflowRegistry>(
  'Workflow registry',
);

export const ZERO_WORKFLOW_SERVICE = createZeroRuntimeServiceKey<WorkflowService>(
  'Workflow service',
);

export const ZERO_STORAGE_SERVICE = createZeroRuntimeServiceKey<StorageService>(
  'Storage service',
);

export const ZERO_STORAGE_STUDIO_SERVICE = createZeroRuntimeServiceKey<StorageStudioService>(
  'Storage Studio control-plane service',
);
