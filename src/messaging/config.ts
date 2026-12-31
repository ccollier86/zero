/** Pure opt-in configuration and fixed actor launch; no files are opened or workers started here. */
import { dirname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createAuthorizationKernel, type AccessRequirement } from '../auth/authorization-kernel';
import type { NormalizedAuthBehaviorConfig } from '../auth/types';
import { createSubprocessDatabaseExecutorFactory, type SubprocessDatabaseExecutorFactory, type SubprocessDatabaseExecutorFactoryOptions } from '../databases/subprocess-database-executor-factory';
import { messagingChoice, messagingHash, messagingInteger, messagingRecord, messagingText } from './validation';
import { MESSAGING_ACTOR_FLAG } from './actor-bootstrap';
import { messagingNotificationPath } from './notification-link';
import { resolveMessagingAssistants, type MessagingAssistantConfig, type ResolvedMessagingAssistant } from './assistant-config';
import { resolveMessagingGroups, type MessagingGroupConfig, type ResolvedMessagingGroup } from './group-config';
import { resolveMessagingSupportEntries, type MessagingSupportEntryConfig, type ResolvedMessagingSupportEntry } from './support-entry-config';
import { resolveMessagingSupportInboxes, type MessagingSupportInboxConfig, type ResolvedMessagingSupportInbox } from './support-inbox-config';
import type { DirectReadReceiptPolicy } from './contracts';
import type { MessagingRelationshipPolicy } from './relationship-policy';
import type { ServiceDataScope } from '../auth/service-data-scope';
export type { MessagingSupportEntryConfig } from './support-entry-config';
export type { MessagingSupportInboxConfig } from './support-inbox-config';
export type { MessagingAssistantConfig } from './assistant-config';
export type { MessagingGroupConfig } from './group-config';

export type MessagingNoticeAccepted = (
  notice: { readonly notificationId: string; readonly scope: ServiceDataScope; readonly userIds: readonly string[] },
  delivery: { readonly signal: AbortSignal; isCurrentRecipient(userId: string): boolean },
) => void | Promise<void>;

export interface MessagingConfig {
  /** Ordinary members use private routed support only; authorized support staff retain their existing backend workspace. */
  portal?: boolean;
  /** Internal direct chats only. Defaults to mutual per-conversation consent. */
  directReadReceipts?: DirectReadReceiptPolicy;
  /** Explicitly allow current native DM/group members to request conversation-bound private photos. */
  nativePeerAvatars?: boolean;
  directory?: 'everyone' | 'contacts';
  history?: 'all' | 'since-join';
  rootDirectory?: string;
  actors?: Omit<SubprocessDatabaseExecutorFactoryOptions, 'actorFlag'>;
  maxMessageLength?: number;
  maxParticipants?: number;
  maxActiveDatabases?: number;
  maxDatabaseFiles?: number;
  maxUploadBytes?: number;
  support?: false | { staff?: AccessRequirement; assistant?: string | false; entries?: Readonly<Record<string, MessagingSupportEntryConfig>>;
    inboxes?: Readonly<Record<string, MessagingSupportInboxConfig>>; defaultInbox?: string };
  /** Compatibility alias for the named `default` assistant; support is not required. */
  assistant?: false | MessagingAssistantConfig;
  assistants?: Readonly<Record<string, MessagingAssistantConfig>>;
  groups?: Readonly<Record<string, MessagingGroupConfig>>;
  /** Trusted application admission for private direct chats and managed groups. */
  relationships?: MessagingRelationshipPolicy;
  notifications?: boolean | {
    path?: string;
    onAccepted?: MessagingNoticeAccepted;
    /** Acknowledge this recipient's matching native alerts on actual cursor advances. */
    markReadOnCursor?: boolean;
  };
  /** Maximum parallel I/O activities by default, not one global serialized AI queue. */
  jobs?: { concurrency?: number | 'max' };
}
export interface ResolvedMessagingConfig {
  readonly portal: boolean;
  readonly directReadReceipts: DirectReadReceiptPolicy;
  readonly nativePeerAvatars?: boolean;
  readonly directory: 'everyone' | 'contacts'; readonly history: 'all' | 'since-join'; readonly rootDirectory: string;
  readonly createExecutor: SubprocessDatabaseExecutorFactory; readonly defaultActorEntrypoint: string | null;
  readonly maxMessageLength: number; readonly maxParticipants: number; readonly maxActiveDatabases: number; readonly maxDatabaseFiles: number; readonly maxUploadBytes: number;
  readonly support: false | { readonly staff: AccessRequirement };
  readonly supportEntries: Readonly<Record<string, ResolvedMessagingSupportEntry>>;
  readonly supportInboxes: Readonly<Record<string, ResolvedMessagingSupportInbox>>;
  readonly defaultSupportInbox: string | null;
  readonly assistant: ResolvedMessagingAssistant | false;
  readonly assistants: Readonly<Record<string, ResolvedMessagingAssistant>>;
  readonly groups: Readonly<Record<string, ResolvedMessagingGroup>>;
  readonly relationships?: MessagingRelationshipPolicy;
  readonly notifications: boolean; readonly notificationPath: string; readonly jobConcurrency: number;
  readonly onNoticeAccepted?: MessagingNoticeAccepted;
  readonly markReadOnCursor?: boolean;
}
/** Explicit auth:false never becomes an unauthenticated messaging service. */
export function resolveMessagingConfig(input: boolean | MessagingConfig | undefined, projectRoot: string, auth: NormalizedAuthBehaviorConfig | null): ResolvedMessagingConfig | false {
  if (input === false || input === undefined) return false;
  if (!auth) throw new Error('[messaging] Guardian must be enabled.');
  const r = input === true ? {} : messagingRecord(input, ['portal', 'directReadReceipts', 'nativePeerAvatars', 'directory', 'history', 'rootDirectory', 'actors', 'maxMessageLength', 'maxParticipants', 'maxActiveDatabases', 'maxDatabaseFiles', 'maxUploadBytes', 'support', 'assistant', 'assistants', 'groups', 'relationships', 'notifications', 'jobs']);
  if (r.nativePeerAvatars !== undefined && typeof r.nativePeerAvatars !== 'boolean') throw new Error('[messaging] nativePeerAvatars must be boolean.');
  if (r.portal !== undefined && typeof r.portal !== 'boolean') throw new Error('[messaging] portal must be boolean.');
  if (r.portal === true && r.support === false) throw new Error('[messaging] Portal messaging requires support admission.');
  if (r.rootDirectory !== undefined && (typeof r.rootDirectory !== 'string' || !r.rootDirectory.trim() || r.rootDirectory.includes('\0'))) throw new Error('[messaging] Invalid private messaging root.');
  const entry = r.actors === undefined ? packagedMessagingActor(projectRoot) : null;
  const actors = r.actors === undefined ? { launch: { kind: 'source' as const, entrypoint: entry! }, env: {} } : messagingRecord(r.actors, ['launch', 'env', 'executor']);
  const support = r.support === undefined ? r.portal === true ? {} : false : r.support === false ? false
    : messagingRecord(r.support, ['staff', 'assistant', 'entries', 'inboxes', 'defaultInbox']);
  const staff = support === false ? null : structuredClone(support.staff ?? (auth.tenancy.mode === 'multi' ? { permission: 'tenant.members:manage' } : 'admin')) as AccessRequirement;
  if (staff !== null) {
    const compiled = createAuthorizationKernel(auth).compile(staff, { user: 'required', credentials: ['session'] });
    if (!compiled.platformRoleGroups.length && !compiled.scopeRoleGroups.length && !compiled.allPermissions.length && !compiled.anyPermissionGroups.length && !compiled.propertyGroups.length) throw new Error('[messaging] Support must require a Guardian role, permission or trusted property.');
  }
  // Each tenant is also a separately scoped durable logging source. Keep the
  // catalog bounded; core Logging still enforces its aggregate source budget.
  const maxActiveDatabases = messagingInteger(r.maxActiveDatabases ?? 4, 1, 64), maxDatabaseFiles = messagingInteger(r.maxDatabaseFiles ?? 1000, maxActiveDatabases, 10000);
  const assistantConfiguration = resolveMessagingAssistants(r, auth);
  const groups = resolveMessagingGroups(r.groups, auth);
  if (r.relationships !== undefined && (typeof r.relationships !== 'function' || auth.tenancy.mode !== 'single' ||
    r.portal === true || r.directory === 'contacts' || support !== false || Object.keys(assistantConfiguration.assistants).length || Object.keys(groups).length)) {
    throw new Error('[messaging] Relationships require single tenancy with an application-owned direct directory and group catalog.');
  }
  const supportEntries = resolveMessagingSupportEntries(support === false ? undefined : support.entries, auth, assistantConfiguration.assistants, assistantConfiguration.assistant ? assistantConfiguration.assistant.id : null);
  const supportInboxes = resolveMessagingSupportInboxes(support === false ? undefined : support.inboxes, auth, assistantConfiguration.assistants, assistantConfiguration.assistant ? assistantConfiguration.assistant.id : null);
  const inboxIds = Object.keys(supportInboxes);
  if (Object.keys(supportEntries).length + inboxIds.length > 32 || inboxIds.some(id => Object.hasOwn(supportEntries, id))) throw new Error('[messaging] Support entries and inboxes require unique names and at most 32 combined destinations.');
  const defaultSupportInbox = support === false || support.defaultInbox === undefined ? inboxIds.length === 1 ? inboxIds[0]! : null : messagingText(support.defaultInbox, 64);
  if (defaultSupportInbox !== null && !Object.hasOwn(supportInboxes, defaultSupportInbox)) throw new Error('[messaging] The default support inbox is not configured.');
  const notice = r.notifications === undefined || r.notifications === false ? false : r.notifications === true ? {} : messagingRecord(r.notifications, ['path', 'onAccepted', 'markReadOnCursor']);
  if (notice && notice.markReadOnCursor !== undefined && typeof notice.markReadOnCursor !== 'boolean') {
    throw new TypeError('[messaging] markReadOnCursor must be boolean.');
  }
  const onNoticeAccepted = notice === false ? undefined : notice.onAccepted;
  if (onNoticeAccepted !== undefined && typeof onNoticeAccepted !== 'function') throw new Error('[messaging] Notification acceptance hooks must be functions.');
  const notificationPath = messagingNotificationPath(notice === false ? '/messages' : notice.path ?? '/messages');
  const jobs = r.jobs === undefined ? {} : messagingRecord(r.jobs, ['concurrency']);
  const jobConcurrency = jobs.concurrency === undefined || jobs.concurrency === 'max' ? 100 : messagingInteger(jobs.concurrency, 1, 100);
  const directReadReceipts = r.directReadReceipts === undefined ? 'mutual' : messagingChoice(r.directReadReceipts, ['mutual', 'required']);
  return Object.freeze({ portal: r.portal === true, directReadReceipts, nativePeerAvatars: r.nativePeerAvatars === true, directory: messagingChoice(r.directory ?? 'everyone', ['everyone', 'contacts']), history: messagingChoice(r.history ?? 'all', ['all', 'since-join']),
    rootDirectory: resolve(projectRoot, r.rootDirectory as string ?? 'data/zero.messaging'),
    createExecutor: createSubprocessDatabaseExecutorFactory({ ...actors, actorFlag: MESSAGING_ACTOR_FLAG } as unknown as SubprocessDatabaseExecutorFactoryOptions), defaultActorEntrypoint: entry,
    maxMessageLength: messagingInteger(r.maxMessageLength ?? 20000, 1, 20000), maxParticipants: messagingInteger(r.maxParticipants ?? 100, 2, 100), maxActiveDatabases, maxDatabaseFiles,
    maxUploadBytes: messagingInteger(r.maxUploadBytes ?? 16 * 1024 * 1024, 1024, 256 * 1024 * 1024), support: staff === null ? false : Object.freeze({ staff: deepFreeze(staff) }),
    ...assistantConfiguration, supportEntries, supportInboxes, defaultSupportInbox, groups,
    ...(typeof r.relationships === 'function' ? { relationships: r.relationships as MessagingRelationshipPolicy } : {}),
    notifications: notice !== false, notificationPath, jobConcurrency,
    ...(notice && notice.markReadOnCursor === true ? { markReadOnCursor: true } : {}),
    ...(typeof onNoticeAccepted === 'function' ? { onNoticeAccepted: onNoticeAccepted as MessagingNoticeAccepted } : {}) });
}
function packagedMessagingActor(projectRoot: string): string {
  const adjacent = fileURLToPath(new URL('./actor-entry.ts', import.meta.url)); if (existsSync(adjacent)) return adjacent;
  try { const path = join(dirname(Bun.resolveSync('@zero/framework/messaging/server', projectRoot)), 'actor-entry.ts'); if (existsSync(path)) return path; } catch { /* Startup reports a safe not-ready error. */ }
  return adjacent;
}
function deepFreeze<T>(value: T): T { if (value && typeof value === 'object') { for (const child of Object.values(value)) deepFreeze(child); Object.freeze(value); } return value; }
