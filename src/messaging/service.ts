/** Guardian-bound messaging facade. Mints actors and job policy; delegates closed transactions to private Fabric workers. */
import { AuthError, type AuthContext } from '../auth/types';
import type { UserAvatarPresentation } from '../auth/auth-user-avatar-types';
import type { RequestAuthorizationAccess } from '../auth/authorization-access';
import { serviceDataScopeKey, type ServiceDataScope } from '../auth/service-data-scope';
import type { LoggingRuntime } from '../logging/logging-runtime';
import { runWithLoggingAttribution } from '../logging/logging-attribution';
import type { ResolvedMessagingConfig } from './config';
import type { MessagingJobs } from './jobs';
import type { MessagingRuntime } from './runtime';
import { createZeroRuntimeServiceKey } from '../runtime/zero-app-runtime';
import type { ReceiptProjection } from './read-evidence';
import type { MessagingActor } from './realm-model';
import { messagingIntentTransportKey } from './realm';
import { createMessagingActorResolver, sameMessagingAdmission } from './authority';
import { messagingSupportInboxes, selectMessagingSupportInbox } from './support-inbox-policy';
import { messagingArray, messagingChoice, messagingFail, messagingHash, messagingId, messagingInteger, messagingRecord, messagingText } from './validation';
import type { ConversationRecord, DurableMessage, MessagingDirectoryEntry, MessagingMutationOptions, MessagingPage, MessagingContact } from './contracts';
import type { MessagingReadSharing, MessagingReadTime } from './contracts';
import type { MessagingServerApi } from './server-contracts';
import type { MessagingAttachmentService } from './attachment-service';
import { projectMessagingCommit as afterCommit } from './mutation-projection';
import { auditMessagingRead, type MessagingReadAction } from './read-audit';
import { messagingAssistantId } from './assistant-config';
import { directMessagingDisplay } from './conversation-display';
import { MessagingVisitors } from './visitor-service';
import { selectMessagingConversationAssistant, type MessagingAssistantRoute } from './assistant-selection';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import type { MessagingRelationshipNotice, MessagingRelationshipReader } from './relationship-policy';
import { captureGroupReuse, groupRoster } from './matching-group';
import { assertInboxActor, captureInboxIds, type InboxProjection } from './inbox-queries';
import { captureDirectReuse } from './matching-direct';
import { captureMessagingMentions } from './message-mentions';
import { mentionLabel } from './mention-boundaries';
import { captureNativeAvatarAudience } from './native-avatar';
import type { MessagingRoster } from './mention-roster';

export interface MessagingAuthority { readonly access: RequestAuthorizationAccess; readonly scope: ServiceDataScope; assertCurrentAuthoritySync(): void }
export interface MessagingDirectory {
  assertScope(scope: ServiceDataScope): void;
  /** Must be synchronous and return no authority supplied by the client. */
  assertRecipient(scope: ServiceDataScope, userId: string): void;
  list(scope: ServiceDataScope, actorId: string, query: { after?: string; limit?: number; search?: string }, staffOnly?: boolean, directPeers?: readonly string[]): MessagingPage<MessagingDirectoryEntry>;
  resolve?(scope: ServiceDataScope, userIds: readonly string[], options?: { readonly namesOnly: true }): readonly MessagingDirectoryEntry[];
  /** Synchronous current SYSTEM eligibility, evaluated only when a new native notice is first committed. */
  notificationRecipient(scope: ServiceDataScope, userId: string, staff: boolean, conversationKind?: string | null): boolean;
  /** Current account, tenant and named-bot policy; absent adapters never admit internal assistant work. */
  assistantRecipient?(scope: ServiceDataScope, userId: string, assistantId: string): boolean;
  groupRecipient?(scope: ServiceDataScope, userId: string, groupId: string): boolean;
  relationshipRecipients?(scope: ServiceDataScope, notice: MessagingRelationshipNotice): ReadonlySet<string>;
  groupCandidates?(scope: ServiceDataScope, after: string, limit: number): { readonly ids: readonly string[]; readonly hasMore: boolean };
  supportRecipient?(scope: ServiceDataScope, userId: string, entryId: string): boolean;
  /** Current staff admission to an authenticated inbox, never a same-name public entry. */
  inboxStaffRecipient?(scope: ServiceDataScope, userId: string, inboxId: string): boolean;
  inboxRecipient?(scope: ServiceDataScope, userId: string, inboxId: string): boolean;
}
export interface MessagingDependencies { readonly runtime: MessagingRuntime; readonly config: ResolvedMessagingConfig; readonly directory: MessagingDirectory; readonly attachments: MessagingAttachmentService; readonly logging?: LoggingRuntime; readonly jobs?: Pick<MessagingJobs, 'wake'> & Partial<Pick<MessagingJobs, 'reconcileNotificationReads'>>; readonly groups?: { ensure(scope: ServiceDataScope): Promise<void> }; readonly getEphemeral?: () => import('../sync/ephemeral-channel').EphemeralChannel | null; readonly relationships?: MessagingRelationshipReader;
  /** Optional Guardian composition, evaluated only after ordinary messaging identity admission. */
  readonly nativeAvatarsReady?: () => boolean;
  readonly privateAvatar?: (auth: AuthContext, subjectId: string) => UserAvatarPresentation | null }
export const ZERO_MESSAGING = createZeroRuntimeServiceKey<MessagingService>('Managed messaging service');
/** Request-local closures retain no ambient mutable user, selected organization or native upload grants. */
export class MessagingService {
  readonly visitors: MessagingVisitors;
  constructor(private readonly deps: MessagingDependencies) { this.visitors = new MessagingVisitors(deps); }
  get runtime(): MessagingRuntime { return this.deps.runtime; }
  /** @internal Guardian requests this fence separately for every descriptor and image. */
  nativeAvatarAudience(authority: MessagingAuthority, id: string, peer: string, signal: AbortSignal) {
    return captureNativeAvatarAudience(this.deps, authority, id, peer, signal);
  }
  /** @internal Reserved Sync typing uses current canonical membership, never a delayed RoomService shadow. */
  async typingMember(authority: MessagingAuthority, id: string, staffOnly: boolean, write: boolean): Promise<boolean> {
    const resolve = createMessagingActorResolver(authority, this.deps.config, this.deps.relationships), captured = resolve(write);
    const check = () => { if (!sameMessagingAdmission(resolve(write), captured)) throw new AuthError('Messaging authority changed.', 'AUTH_STATE_CHANGED', 409); };
    try {
      const result = await this.runtime.read<{ active: boolean; staff: boolean }>(authority.scope, 'messaging.typing', { actor: captured, id: messagingId(id) }, check);
      return result.active && (!staffOnly || result.staff);
    } catch (error) { if (error instanceof AuthError && [403, 404].includes(error.status)) return false; throw error; }
  }
  forAuthority(authority: MessagingAuthority): MessagingServerApi {
    return this.facade(authority, true);
  }
  /** @internal Already-admitted live snapshots reauthorize normally, but are not new semantic reads or human views. */
  projectionForAuthority(authority: MessagingAuthority): MessagingServerApi {
    return this.facade(authority, false);
  }
  private facade(authority: MessagingAuthority, recordReads: boolean): MessagingServerApi {
    const identity = authority.access.requireUser(), scope = authority.scope, scopeId = serviceDataScopeKey(scope);
    const actor = createMessagingActorResolver(authority, this.deps.config, this.deps.relationships);
    const final = (captured: MessagingActor, write = false, recipients: readonly string[] = []) => () => {
      const current = actor(write);
      if (!sameMessagingAdmission(current, captured)) throw new AuthError('Messaging authority changed.', 'AUTH_STATE_CHANGED', 409);
      for (const id of recipients) this.deps.directory.assertRecipient(scope, id);
    };
    const peer = (recipients: readonly string[] = [], failure: 'MESSAGING_NOT_FOUND' | 'MESSAGING_PEER_RESTRICTED' = 'MESSAGING_NOT_FOUND') => {
      const current = actor();
      if (current.portal) messagingFail('MESSAGING_FORBIDDEN', 403);
      const direct = current.directEpochs;
      if (direct && recipients.some(id => !Object.hasOwn(direct, id))) messagingFail(failure, failure === 'MESSAGING_PEER_RESTRICTED' ? 403 : 404);
      if (this.deps.config.portal) for (const id of recipients) if (!this.deps.directory.notificationRecipient(scope, id, true)) messagingFail(failure, failure === 'MESSAGING_PEER_RESTRICTED' ? 403 : 404);
    };
    const mutation = (input: MessagingMutationOptions) => {
      const value = messagingRecord(input, ['requestId', 'signal']), requestId = messagingId(value.requestId), signal = value.signal;
      if (signal !== undefined && !(signal instanceof AbortSignal)) messagingFail('MESSAGING_INPUT_INVALID', 422);
      (signal as AbortSignal | undefined)?.throwIfAborted();
      return { requestId, signal: signal as AbortSignal | undefined };
    };
    const prepare = (name: string, input: object) => {
      const value = input as { id?: unknown; conversationId?: unknown };
      return !actor().portal && (name === 'messaging.conversations' || [value.id, value.conversationId].some(id => typeof id === 'string' && id.startsWith('group_'))) ? this.deps.groups?.ensure(scope) : undefined;
    };
    const read = async <T>(name: string, input: object, signal?: AbortSignal): Promise<T> => {
      const captured = actor(), check = final(captured); await prepare(name, input); check();
      return this.runtime.read<T>(scope, name, { ...input, actor: captured }, check, signal);
    };
    const audit = <T>(action: MessagingReadAction, conversationId: string | null, operation: () => Promise<T>): Promise<T> => {
      const captured = actor(), check = final(captured);
      return auditMessagingRead(recordReads ? this.deps.logging : undefined, {
        sourceId: 'messaging-request:' + messagingHash([captured.id]).slice(0, 40), origin: 'backend',
        scope: scope.tenantId === null ? { kind: 'application', tenantId: null } : { kind: 'tenant', tenantId: scope.tenantId },
        actor: { kind: 'user', id: captured.id, sessionId: identity.sessionId ?? null, initiatorId: null },
        requestId: null, correlationId: null, policyVersion: this.deps.logging?.config.policyVersion ?? 'disabled',
      }, action, conversationId, check, operation);
    };
    const attributed = <T>(captured: MessagingActor, opts: MessagingMutationOptions, check: () => void, operation: () => Promise<T>): Promise<T> => {
      const logging = this.deps.logging;
      return logging ? runWithLoggingAttribution(logging, { sourceId: 'messaging-request:' + messagingHash([captured.id]).slice(0, 40), origin: 'backend',
        scope: scope.tenantId === null ? { kind: 'application', tenantId: null } : { kind: 'tenant', tenantId: scope.tenantId },
        actor: { kind: 'user', id: captured.id, sessionId: identity.sessionId ?? null, initiatorId: null }, requestId: opts.requestId, correlationId: null, policyVersion: logging.config.policyVersion,
      }, check, operation) : operation();
    };
    const write = <T>(name: string, input: object, options: MessagingMutationOptions, recipients: readonly string[] = [], extra?: () => void): Promise<T> => {
      const captured = actor(true), opts = mutation(options), base = final(captured, true, recipients), check = () => { base(); extra?.(); };
      check(); const payload = cloneDatabaseSerializableValue({ ...input, actor: captured, requestId: opts.requestId });
      // Fabric deduplicates this exact private snapshot. The actor's durable
      // intent receipt independently binds the public request ID and user intent.
      // A policy/configuration change must not turn an unchanged public retry
      // into a transport-payload conflict or a second accepted domain operation.
      const transport = messagingIntentTransportKey('messaging', [scopeId, captured.kind, captured.id, opts.requestId, name, payload]);
      return attributed(captured, opts, check, async () => { await prepare(name, payload as object); check(); return this.runtime.write<T>(scope, name, payload, transport, check, opts.signal); }).then(value => {
        this.deps.jobs?.wake(scope); return value;
      }, error => { if (error?.code === 'DATABASE_OUTCOME_UNKNOWN') this.deps.jobs?.wake(scope); throw error; });
    };
    const privateAvatar = (id: string): UserAvatarPresentation | null | undefined => {
      if (!this.deps.privateAvatar) return undefined;
      // An optional photo may fail closed without turning a readable chat into
      // a failure. The actor/final fences still reject lost chat authority.
      try { return this.deps.privateAvatar(authority.access.requireUser(), id); } catch { return null; }
    };
    const people = (ids: readonly string[]) => (this.deps.directory.resolve?.(scope, ids) ?? []).map(row => ({ ...row,
      ...(this.deps.privateAvatar ? { privateAvatar: privateAvatar(row.id) ?? null } : {}) }));
    const roster = (id: string, signal?: AbortSignal) => read<MessagingRoster>('messaging.conversation.roster', { id: messagingId(id) }, signal);
    const writeScope = identity.sessionKind !== 'native' || identity.scope?.includes('messaging:write');
    const mentionScope = !!this.deps.directory.resolve && writeScope;
    /** Use current named eligibility, never a fallback label, stale client list or an account outside this chat. */
    const mentionTargets = (record: MessagingRoster, displays: readonly MessagingDirectoryEntry[]) => {
      const labels = new Map<string, string>();
      if (!mentionScope || !record.canMention) return labels;
      const group = record.managedGroupId;
      const related = group && this.deps.relationships ? this.deps.directory.relationshipRecipients?.(scope, {
        conversationKind: record.kind, managedGroupId: group, senderId: identity.userId, relationshipEpochs: record.epochs,
      }) : undefined;
      for (const display of displays) {
        const label = mentionLabel(display.name);
        if (!label || display.id === identity.userId) continue;
        if (group && !(this.deps.relationships ? related?.has(display.id) : this.deps.directory.groupRecipient?.(scope, display.id, group))) continue;
        if (this.deps.config.portal && !this.deps.directory.notificationRecipient(scope, display.id, true, record.kind)) continue;
        labels.set(display.id, label);
      }
      return labels;
    };
    const required = this.deps.config.directReadReceipts === 'required';
    const eligiblePeer = (peerId: string) => this.deps.directory.notificationRecipient(scope, messagingId(peerId), false, 'direct');
    // Never let a private actor key escape the facade. Check each distinct Guardian
    // recipient once per result, never cache eligibility across live snapshots.
    const releaseMessages = () => {
      const eligibility = new Map<string, boolean>();
      return <T extends DurableMessage>(item: T): T => {
        if (!('receiptPeerId' in item) && item.readAt === undefined) return item;
        const { receiptPeerId, ...message } = item as ReceiptProjection;
        if (required && receiptPeerId && (item.authorId === identity.userId || item.authorId === receiptPeerId) && item.readAt != null) {
          if (!eligibility.has(receiptPeerId)) eligibility.set(receiptPeerId, eligiblePeer(receiptPeerId));
          if (eligibility.get(receiptPeerId)) return message as T;
        }
        return { ...message, readAt: null } as T;
      };
    };
    const decorate = (rows: readonly ConversationRecord[]) => {
      const release = releaseMessages();
      return directMessagingDisplay(rows, people).map(row => {
        const assistant = row.assistantId ? this.deps.config.assistants[row.assistantId] : undefined;
        const inbox = row.inboxId ? this.deps.config.supportInboxes?.[row.inboxId] : undefined;
        return { ...row, ...(row.lastMessage ? { lastMessage: release(row.lastMessage) } : {}),
          ...(assistant ? { assistantName: assistant.name } : {}), ...(inbox ? { inboxTitle: inbox.title } : {}) };
      });
    };
    const conversation = async (id: string, signal?: AbortSignal, directPeer?: string) => {
      const captured = actor(), check = final(captured, !!directPeer, directPeer ? [directPeer] : []);
      const row = await read<ConversationRecord>('messaging.conversation', { id: messagingId(id),
        ...(directPeer ? { directPeer, contactsOnly: this.deps.config.directory === 'contacts' } : {}) }, signal);
      check(); const result = decorate([row])[0]!; check(); return result;
    };
    const message = async (conversationId: string, id: string, signal?: AbortSignal) => {
      const item = await read<DurableMessage>('messaging.message', { conversationId: messagingId(conversationId), id: messagingId(id) }, signal);
      return releaseMessages()(item);
    };
    /** Never expose a peer key or a unilateral choice in the browser-facing preference. */
    const readSharing = async (id: string, signal?: AbortSignal): Promise<MessagingReadSharing> => {
      const { peerId, enabled, mutual, revision } = await read<MessagingReadSharing & { peerId: string }>(
        'messaging.conversation.read-sharing', { id }, signal);
      return { enabled, revision, mutual: mutual && eligiblePeer(peerId), ...(required ? { policy: 'required' as const } : {}) };
    };
    const changeConversation = (id: string, expectedRevision: number, action: string, value: unknown, options: MessagingMutationOptions) => {
      const target = messagingId(id), revision = messagingInteger(expectedRevision);
      if (action === 'add' || action === 'transfer') peer([messagingId(value)]);
      return afterCommit(write('messaging.conversation.change', { id: target, expectedRevision: revision, action, value,
        ...(action === 'add' ? { maxParticipants: this.deps.config.maxParticipants, contactsOnly: this.deps.config.directory === 'contacts', history: this.deps.config.history } : {}) }, options,
      action === 'add' || action === 'transfer' ? [messagingId(value)] : [], action === 'add' || action === 'transfer' ? () => peer([messagingId(value)]) : undefined), () => conversation(target, options.signal));
    };
    const assistantPolicy = this.deps.config.support && this.deps.config.assistant ? this.deps.config.assistant.policyHash : null;
    const inboxAssistants = Object.fromEntries(Object.values(this.deps.config.supportInboxes ?? {}).flatMap(inbox => inbox.assistantId ? [[inbox.id, inbox.assistantId]] : []));
    const assistantFor = async (id: string, signal?: AbortSignal) => selectMessagingConversationAssistant(this.deps.config,
      await read<MessagingAssistantRoute>('messaging.assistant.route', { id: messagingId(id) }, signal));
    const ownership = async (id: string, expectedEpoch: number, owner: 'human' | 'assistant' | 'triage', options: MessagingMutationOptions) => {
      const current = await conversation(messagingId(id), options.signal), assistantId = current.assistantId ?? (this.deps.config.assistant ? this.deps.config.assistant.id : null);
      const selected = owner === 'assistant' ? await assistantFor(current.id, options.signal) : undefined;
      if (owner === 'assistant' && (!selected || !actor(true).assistantPolicies?.[selected.id])) messagingFail('MESSAGING_FORBIDDEN', 403);
      if (owner === 'assistant' && !this.deps.jobs) messagingFail('MESSAGING_NOT_READY', 503);
      return afterCommit(write('messaging.conversation.owner', { id, expectedEpoch: messagingInteger(expectedEpoch), owner, assistantPolicy: selected?.policyHash ?? null,
        assistantId }, options), () => conversation(id, options.signal));
    };
    const contact = <T>(action: string, userId: string, options: MessagingMutationOptions, expectedRevision?: number): Promise<T> => {
      if (this.deps.relationships) messagingFail('MESSAGING_FORBIDDEN', 403);
      peer([messagingId(userId)]);
      return write<T>('messaging.contact', { action, userId: messagingId(userId), ...(expectedRevision === undefined ? {} : { expectedRevision: messagingInteger(expectedRevision) }) }, options, action === 'request' || action === 'block' ? [userId] : [], () => peer([userId]));
    };
    const jobs = this.deps.jobs;
    const reconcile = jobs?.reconcileNotificationReads?.bind(jobs);
    const api: MessagingServerApi = {
      ...(recordReads && this.deps.config.notifications && this.deps.config.markReadOnCursor && reconcile ? {
        reconcileNotificationReads: async (ids: readonly string[], options?: { readonly signal?: AbortSignal }) => {
          const captured = actor(true), check = final(captured, true);
          const signal = options === undefined ? undefined : messagingRecord(options, ['signal']).signal;
          if (signal !== undefined && !(signal instanceof AbortSignal)) messagingFail('MESSAGING_INPUT_INVALID', 422);
          await reconcile(scope, captured, ids, check, signal);
        },
      } : {}),
      assistants: {
        list: options => audit('assistants', null, async () => {
          const captured = actor(), check = final(captured); check(); options?.signal?.throwIfAborted();
          if (captured.portal) return { items: [], hasMore: false, nextCursor: null };
          const items = Object.values(this.deps.config.assistants).filter(value => captured.assistantPolicies?.[value.id]).sort((a, b) => a.id.localeCompare(b.id))
            .map(({ id, name, description }) => ({ id, name, description }));
          check(); return { items, hasMore: false, nextCursor: null };
        }),
        open: (id, input, options) => {
          peer();
          const assistantId = messagingAssistantId(id), assistant = this.deps.config.assistants[assistantId], r = messagingRecord(input, ['title']), opts = mutation(options);
          if (!assistant || !actor(true).assistantPolicies?.[assistantId]) messagingFail('MESSAGING_NOT_FOUND', 404);
          if (!this.deps.jobs) messagingFail('MESSAGING_NOT_READY', 503);
          const conversationId = 'conversation_' + messagingHash([scopeId, identity.userId, opts.requestId]).slice(0, 40);
          return afterCommit(write('messaging.assistant.open', { id: conversationId, assistantId, title: messagingText(r.title ?? assistant.name, 200, true) }, opts), () => conversation(conversationId, opts.signal));
        },
      },
      review: {
        list: (conversationId, query = {}, options) => audit('review.list', messagingId(conversationId), () => read('messaging.reviews', { conversationId: messagingId(conversationId), query }, options?.signal)),
        get: (conversationId, id, options) => audit('review.detail', messagingId(conversationId), () => read('messaging.review', { conversationId: messagingId(conversationId), id: messagingId(id) }, options?.signal)),
        retry: async (conversationId, id, epoch, acknowledgePossibleDuplicate, options) => {
          const selected = await assistantFor(conversationId, options.signal);
          if (!selected || !actor(true).assistantPolicies?.[selected.id]) messagingFail('MESSAGING_FORBIDDEN', 403);
          if (!this.deps.jobs) messagingFail('MESSAGING_NOT_READY', 503);
          return write('messaging.review.resolve', { conversationId, id: messagingId(id), expectedOwnerEpoch: messagingInteger(epoch), action: 'retry', acknowledgePossibleDuplicate, assistantPolicy: selected.policyHash }, options);
        },
        dismiss: (conversationId, id, epoch, options) => write('messaging.review.resolve', { conversationId: messagingId(conversationId), id: messagingId(id), expectedOwnerEpoch: messagingInteger(epoch), action: 'dismiss' }, options),
      },
      attachments: this.deps.attachments.forAuthority({ scope, capture: (write = false) => { const captured = actor(write); return { actor: captured, check: final(captured, write) }; },
        options: mutation, read, write: (name, input, options, fence) => write(name, input, options, [], fence),
        run: (options, operation) => { const captured = actor(true), opts = mutation(options); return attributed(captured, opts, final(captured, true), operation); } }),
      capabilities: async () => {
        const captured = actor();
        return { enabled: true, directory: this.deps.config.directory, canSupport: captured.staff, maxMessageLength: this.deps.config.maxMessageLength, maxParticipants: this.deps.config.maxParticipants, maxUploadBytes: this.deps.config.maxUploadBytes,
          ...(!captured.portal && captured.kind === 'user' ? {
            directReadReceipts: required ? 'required' as const : 'mutual' as const,
            readSharing: !required, sharedItems: true, floatingInbox: true } : {}),
          ...(!captured.portal && captured.kind === 'user' && this.deps.config.nativePeerAvatars && identity.sessionKind === 'native'
            && identity.scope?.includes('profile') && this.deps.nativeAvatarsReady?.() ? { nativePeerAvatars: true } : {}),
          ...(!captured.portal && captured.kind === 'user' && mentionScope ? { mentions: true } : {}),
          ...(!captured.portal && captured.kind === 'user' && writeScope ? { reuseMatchingDirect: true } : {}),
          ...(!captured.portal && captured.directEpochs === undefined ? { historyPeriods: true } : {}),
          ...(!captured.portal && captured.kind === 'user' && captured.directEpochs === undefined
            && this.deps.config.maxParticipants >= 3 ? { reuseMatchingGroup: true } : {}),
          assistant: !captured.portal && Object.keys(captured.assistantPolicies ?? {}).length > 0, notifications: this.deps.config.notifications, support: !!this.deps.config.support,
          supportAssistant: !!this.deps.config.support && !!this.deps.config.assistant && !!captured.assistantPolicies?.[this.deps.config.assistant.id],
          portal: captured.portal === true, supportInboxes: Object.keys(this.deps.config.supportInboxes ?? {}).length > 0,
          ...(captured.directEpochs !== undefined ? { directOnly: true } : {}) };
      },
      directory: (query = {}, options) => audit('directory', null, async () => { const captured = actor(), check = final(captured); check(); options?.signal?.throwIfAborted();
        peer(); const page = this.deps.directory.list(scope, captured.id, query, this.deps.config.portal === true,
          captured.directEpochs ? Object.keys(captured.directEpochs) : undefined);
        check(); const result = { ...page, items: page.items.map(row => ({ ...row,
          ...(this.deps.privateAvatar ? { privateAvatar: privateAvatar(row.id) ?? null } : {}) })) }; check(); return result; }),
      receipt: (requestId, options) => read('messaging.receipt', { requestId: messagingId(requestId) }, options?.signal),
      historyPeriods: {
        list: (query = {}, options) => audit('history', null, () =>
          read('messaging.history.periods', { query: messagingRecord(query, ['after', 'limit']) }, options?.signal)),
        messages: (periodId, query = {}, options) => audit('history', null, () =>
          read('messaging.history.messages', { periodId: messagingId(periodId), query: messagingRecord(query, ['before', 'limit', 'search']) }, options?.signal)),
      },
      inboxSummary: (ids, options) => audit('conversations', null, async () => {
        const captured = actor(), check = final(captured);
        assertInboxActor(captured);
        const page = await read<InboxProjection>('messaging.conversations', { summaryIds: captureInboxIds(ids) }, options?.signal);
        check(); options?.signal?.throwIfAborted();
        const peers = [...new Set(page.heads.flatMap(row => row.peerId ? [row.peerId] : []))];
        const displays = new Map((peers.length ? people(peers) : []).map(display => [display.id, display]));
        const heads = page.heads.map(({ id, kind, title, unread, peerId }) => {
          const display = peerId && displays.get(peerId);
          const label = kind === 'direct' ? (display && display.name.trim() ? display.name : 'Member')
            : title.trim() || (kind === 'group' ? 'Group conversation' : kind === 'assistant' ? 'Assistant' : 'Support');
          if (!display || !display.name.trim()) return { id, kind, unread, label };
          const { name, avatarUrl, privateAvatar } = display;
          return { id, kind, unread, label, peer: { id: display.id, name, avatarUrl, ...(privateAvatar === undefined ? {} : { privateAvatar }) } };
        });
        check(); return { unreadCount: page.unreadCount, heads, ...(page.archivedIds ? { archivedIds: page.archivedIds } : {}) };
      }),
      conversations: {
        list: (query = {}, options) => audit('conversations', null, async () => {
          const captured = actor(), check = final(captured), page = await read<MessagingPage<ConversationRecord>>('messaging.conversations', { query }, options?.signal);
          check(); const result = { ...page, items: decorate(page.items) }; check(); return result;
        }),
        get: (id, options) => audit('conversation', messagingId(id), () => conversation(id, options?.signal)),
        people: (id, options) => audit('directory', messagingId(id), async () => {
          const captured = actor(), check = final(captured), record = await roster(id, options?.signal);
          check(); options?.signal?.throwIfAborted();
          const displays = people(record.participants.filter(row => row.kind === 'user').map(row => row.id));
          const users = new Map(displays.map(row => [row.id, row])), targets = mentionTargets(record, displays);
          const items = record.participants.map(member => ({ id: member.id, kind: member.kind,
            ...(member.kind === 'user' && targets.has(member.id) ? { mentionable: true } : {}),
            name: member.kind === 'user' ? users.get(member.id)?.name ?? 'Member' : member.kind === 'external' ? 'Visitor'
              : this.deps.config.assistants[member.id.slice('assistant:'.length)]?.name ?? 'Assistant',
            avatarUrl: member.kind === 'user' ? users.get(member.id)?.avatarUrl ?? null : null,
            ...(this.deps.privateAvatar ? { privateAvatar: member.kind === 'user' ? users.get(member.id)?.privateAvatar ?? null : null } : {}) }));
          check(); return { items, hasMore: false, nextCursor: null };
        }),
        create: (input, options) => {
          const r = messagingRecord(input, ['kind', 'title', 'userIds', 'reuseMatchingGroup', 'reuseMatchingDirect']), opts = mutation(options), users = [...new Set(messagingArray(r.userIds, this.deps.config.maxParticipants - 1).map(messagingId))];
          const kind = messagingChoice(r.kind ?? (users.length === 1 ? 'direct' : 'group'), ['direct', 'group']);
          const reuse = captureGroupReuse(kind, r.reuseMatchingGroup), reuseDirect = captureDirectReuse(kind, r.reuseMatchingDirect);
          if (this.deps.relationships && kind !== 'direct') messagingFail('MESSAGING_FORBIDDEN', 403);
          peer(users);
          const id = 'conversation_' + messagingHash([scopeId, identity.userId, opts.requestId]).slice(0, 40);
          return afterCommit(write<{ id: string }>('messaging.conversation.create', { id, kind, title: messagingText(r.title ?? '', 200, true),
            ...(reuse ? { reuseMatchingGroup: true } : {}), ...(reuseDirect ? { reuseMatchingDirect: true } : {}), userIds: reuse ? users.sort() : users,
            contactsOnly: this.deps.config.directory === 'contacts', maxParticipants: this.deps.config.maxParticipants }, opts, users, () => peer(users)), async accepted => {
            const record = await conversation(accepted.id, opts.signal, reuseDirect ? users[0] : undefined);
            // A concurrent membership change or replay cannot redirect a shortcut to a different audience.
            if ((reuse || reuseDirect) && (record.kind !== kind || record.archived || record.managedGroupId != null
              || record.participants.some(member => member.kind !== 'user')
              || groupRoster(record.participants.map(member => member.id)) !== groupRoster([identity.userId, ...users]))) messagingFail('MESSAGING_REVISION_CONFLICT');
            return record;
          });
        },
        rename: (id, revision, title, opts) => changeConversation(id, revision, 'rename', messagingText(title, 200, true), opts),
        archive: (id, revision, archived, opts) => changeConversation(id, revision, 'archive', archived, opts),
        addParticipant: (id, revision, userId, opts) => changeConversation(id, revision, 'add', messagingId(userId), opts),
        transferOwnership: (id, revision, userId, opts) => changeConversation(id, revision, 'transfer', messagingId(userId), opts),
        removeParticipant: async (id, revision, participantId, opts) => { await write('messaging.conversation.change', { id: messagingId(id), expectedRevision: messagingInteger(revision), action: 'remove', value: messagingId(participantId) }, opts); return { removed: true }; },
        markRead: (id, throughSequence, opts) => afterCommit(write<{ throughSequence: number }>('messaging.conversation.read', {
          id: messagingId(id), throughSequence: messagingInteger(throughSequence, 0),
          ...(this.deps.config.notifications && this.deps.config.markReadOnCursor ? { markReadOnCursor: true } : {}),
        }, opts), async accepted => {
          const current = await conversation(id, opts.signal); return { throughSequence: accepted.throughSequence, unreadCount: current.unreadCount };
        }),
        readSharing: (id, opts) => audit('read.sharing', messagingId(id), () => readSharing(id, opts?.signal)),
        setReadSharing: async (id, enabled, expectedRevision, options) => {
          // Reject even a cached, previously successful opt-out transport key.
          if (required) { actor(true); messagingFail('MESSAGING_FORBIDDEN', 403); }
          if (typeof enabled !== 'boolean') messagingFail('MESSAGING_INPUT_INVALID', 422);
          const opts = mutation(options), input = { id: messagingId(id), enabled, expectedRevision: messagingInteger(expectedRevision, 0) };
          // Positive consent needs a current peer at commit. A member can still turn off an old preference.
          const recipients = enabled ? [(await read<{ peerId: string }>('messaging.conversation.read-sharing', { id }, opts.signal)).peerId] : [];
          return afterCommit(write('messaging.conversation.set-read-sharing', input, opts, recipients, () => peer(recipients)),
            () => readSharing(id, opts.signal));
        },
        readTime: (id, messageId, opts) => audit('read.time', messagingId(id), async () => {
          const { peerId, readAt } = await read<MessagingReadTime & { peerId?: string }>(
            'messaging.conversation.read-time', { id, messageId: messagingId(messageId) }, opts?.signal);
          return { readAt: peerId && eligiblePeer(peerId) ? readAt : null };
        }),
        takeover: (id, epoch, opts) => ownership(id, epoch, 'human', opts),
        handBack: (id, epoch, owner, opts) => ownership(id, epoch, messagingChoice(owner, ['assistant', 'triage']), opts),
      },
      messages: {
        get: (conversationId, id, opts) => audit('history', messagingId(conversationId), () => message(conversationId, id, opts?.signal)),
        list: (conversationId, query = {}, opts) => audit('history', messagingId(conversationId), async () => {
          const page = await read<MessagingPage<DurableMessage>>('messaging.messages', { conversationId: messagingId(conversationId), query }, opts?.signal);
          return required ? { ...page, items: page.items.map(releaseMessages()) } : page;
        }),
        send: (conversationId, input, options) => {
          const r = cloneDatabaseSerializableValue(messagingRecord(input, ['text', 'mentions', 'attachmentIds', 'visibility', 'expectedOwnerEpoch'])) as Readonly<Record<string, unknown>>, opts = mutation(options);
          const text = r.mentions === undefined ? '' : messagingText(r.text, this.deps.config.maxMessageLength, true);
          const mentions = captureMessagingMentions(r.mentions, text, identity.userId);
          const portalActor = this.deps.config.portal ? actor(true) : null, current = portalActor ? final(portalActor, true) : undefined;
          const commit = (recipients: readonly string[] = [], peerRevision?: number, checkMentions?: () => void) => afterCommit(write<DurableMessage>('messaging.message.send', {
            ...r, conversationId: messagingId(conversationId), id: 'message_' + messagingHash([scopeId, identity.userId, opts.requestId]).slice(0, 40), maxMessageLength: this.deps.config.maxMessageLength,
            ...(peerRevision === undefined ? {} : { peerRevision }), assistantEnabled: Boolean(assistantPolicy), assistantPolicy, inboxAssistants, notificationsEnabled: this.deps.config.notifications, notificationPath: this.deps.config.notificationPath,
          }, opts, recipients, () => { current?.(); if (portalActor && peerRevision !== undefined) peer(recipients, 'MESSAGING_PEER_RESTRICTED'); checkMentions?.(); }), accepted => message(conversationId, accepted.id, opts.signal));
          if (mentions.length) {
            const captured = actor(true), check = final(captured, true);
            if (captured.portal || r.visibility === 'staff') messagingFail('MESSAGING_INPUT_INVALID', 422);
            return roster(conversationId, opts.signal).then(record => {
              check();
              const users = record.participants.filter(row => row.kind === 'user' && row.id !== captured.id).map(row => row.id);
              const ids = [...new Set(mentions.map(item => item.userId))];
              if (!record.canMention || ids.some(id => !users.includes(id))) messagingFail('MESSAGING_INPUT_INVALID', 422);
              // Only admitted, bounded targets reach the directory. Recheck names and scope at commit admission.
              return commit(portalActor ? users : ids, record.revision, () => {
                const labels = mentionTargets(record, this.deps.directory.resolve?.(scope, ids, { namesOnly: true }) ?? []);
                if (mentions.some(({ userId, start, length }) => labels.get(userId) !== text.slice(start, start + length))) {
                  messagingFail('MESSAGING_INPUT_INVALID', 422);
                }
              });
            });
          }
          // Ordinary portal actors are already support-only in the worker.
          // Only operators need the extra retained-peer recipient preflight.
          if (!portalActor || portalActor.portal) return commit();
          return conversation(conversationId, opts.signal).then(record => {
            if (record.kind !== 'direct' && record.kind !== 'group') return commit();
            const recipients = record.participants.filter(member => member.kind === 'user' && member.id !== identity.userId).map(member => member.id);
            peer(recipients, 'MESSAGING_PEER_RESTRICTED'); return commit(recipients, record.revision);
          });
        },
        edit: (conversationId, id, revision, text, opts) => afterCommit(write('messaging.message.change', { conversationId: messagingId(conversationId), id: messagingId(id), expectedRevision: messagingInteger(revision), text: messagingText(text, this.deps.config.maxMessageLength), action: 'edit', maxMessageLength: this.deps.config.maxMessageLength, assistantPolicy, inboxAssistants }, opts), () => message(conversationId, id, opts.signal)),
        remove: (conversationId, id, revision, opts) => afterCommit(write('messaging.message.change', { conversationId: messagingId(conversationId), id: messagingId(id), expectedRevision: messagingInteger(revision), action: 'remove', maxMessageLength: this.deps.config.maxMessageLength, assistantPolicy, inboxAssistants }, opts), () => message(conversationId, id, opts.signal)),
        react: (conversationId, id, emoji, selected, opts) => afterCommit(write('messaging.message.react', { conversationId: messagingId(conversationId), id: messagingId(id), emoji, selected }, opts), () => message(conversationId, id, opts.signal)),
      },
      contacts: { list: (query = {}, opts) => audit('contacts', null, async () => {
        const captured = actor(), check = final(captured);
        opts?.signal?.throwIfAborted(); check();
        if (captured.directEpochs) return { items: [], hasMore: false, nextCursor: null };
        const page = await read<MessagingPage<MessagingContact>>('messaging.contacts', { query }, opts?.signal);
        check(); const visible = this.deps.config.portal ? page.items.filter(row => this.deps.directory.notificationRecipient(scope, row.userId, true)) : page.items;
        const names = new Map(people(visible.map(row => row.userId)).map(row => [row.id, row]));
        // Keep the source cursor even when this bounded page masks every old
        // non-operator relationship, so the next admitted page remains reachable.
        const result = { ...page, items: visible.map(row => ({ ...row, name: names.get(row.userId)?.name ?? 'Member', avatarUrl: names.get(row.userId)?.avatarUrl ?? null,
          ...(this.deps.privateAvatar ? { privateAvatar: names.get(row.userId)?.privateAvatar ?? null } : {}) })) }; check(); return result;
      }), request: (userId, opts) => contact('request', userId, opts),
        respond: (userId, revision, accept, opts) => { if (typeof accept !== 'boolean') messagingFail('MESSAGING_INPUT_INVALID', 422); return contact(accept ? 'accept' : 'decline', userId, opts, revision); },
        block: (userId, opts) => contact('block', userId, opts), unblock: (userId, opts) => contact('unblock', userId, opts) },
      support: {
        inboxes: options => audit('support.inboxes', null, async () => {
          const captured = actor(), check = final(captured); check(); options?.signal?.throwIfAborted();
          const items = messagingSupportInboxes(this.deps.config, captured); check(); return { items, hasMore: false, nextCursor: null };
        }),
        open: (input, options) => {
          if (!this.deps.config.support) messagingFail('MESSAGING_FORBIDDEN', 403);
          const r = messagingRecord(input, ['title', 'mode', 'inboxId']), opts = mutation(options), id = 'conversation_' + messagingHash([scopeId, identity.userId, opts.requestId]).slice(0, 40);
          const inbox = selectMessagingSupportInbox(this.deps.config, actor(true), r.inboxId);
          const mode = r.mode === undefined ? undefined : messagingChoice(r.mode, ['assistant', 'human']);
          const selectedAssistant = inbox ? inbox.assistantId ? this.deps.config.assistants[inbox.assistantId] : null : this.deps.config.assistant || null;
          const automated = !!selectedAssistant && !!actor().assistantPolicies?.[selectedAssistant.id];
          if (mode !== 'human' && automated && !this.deps.jobs) messagingFail('MESSAGING_NOT_READY', 503);
          if (mode === 'assistant' && !automated) messagingFail('MESSAGING_FORBIDDEN', 403);
          return afterCommit(write('messaging.support.open', { id, title: messagingText(r.title ?? inbox?.title ?? '', 200, true), owner: mode !== 'human' && automated ? 'assistant' : 'triage', channelId: null,
            assistantId: selectedAssistant?.id ?? null, ...(inbox ? { entryId: inbox.id, openIntent: { title: r.title === undefined ? null : messagingText(r.title, 200, true), mode: mode ?? null } } : {}) }, opts), () => conversation(id, opts.signal));
        },
        queue: (query = {}, opts) => audit('support.queue', null, () => read('messaging.support.queue', { query }, opts?.signal)),
        claim: (id, epoch, opts) => afterCommit(write('messaging.support.claim', { id: messagingId(id), expectedEpoch: messagingInteger(epoch), maxParticipants: this.deps.config.maxParticipants }, opts), () => conversation(id, opts.signal)),
        requestHuman: (id, epoch, opts) => {
          if (!this.deps.config.support) messagingFail('MESSAGING_FORBIDDEN', 403);
          return afterCommit(write('messaging.support.request-human', { id: messagingId(id), expectedEpoch: messagingInteger(epoch) }, opts), () => conversation(id, opts.signal));
        },
      },
    };
    return Object.freeze({ ...api, historyPeriods: Object.freeze(api.historyPeriods), assistants: Object.freeze(api.assistants), review: Object.freeze(api.review), conversations: Object.freeze(api.conversations), messages: Object.freeze(api.messages), contacts: Object.freeze(api.contacts), support: Object.freeze(api.support) });
  }
}
