/** Browser-safe durable messaging contracts. Identifiers and display data never confer access. */
export const MESSAGING_API = '/api/messaging';
import type { MessagingAttachmentsApi } from './attachment-contracts';
import type { UserAvatarPresentation } from '../auth/auth-user-avatar-types';
export interface MessagingMutationOptions { readonly requestId: string; readonly signal?: AbortSignal }
export interface MessagingReadOptions { readonly signal?: AbortSignal }
export type DirectReadReceiptPolicy = 'mutual' | 'required';
/** A private per-direct-conversation preference. Revision belongs to the requesting member only. */
export interface MessagingReadSharing { readonly policy?: DirectReadReceiptPolicy; readonly enabled: boolean; readonly mutual: boolean; readonly revision: number }
/** Server time of the first retained peer acknowledgment, or null when no evidence may be shown. */
export interface MessagingReadTime { readonly readAt: number | null }
export type ConversationKind = 'direct' | 'group' | 'support' | 'assistant';
export type ConversationRole = 'owner' | 'member' | 'staff' | 'customer';
export type ConversationOwner = 'triage' | 'human' | 'assistant';
export const MESSAGING_REACTIONS = ['👍', '❤️', '😂', '🎉', '😮', '😢', '🙏', '✅'] as const;
export interface ConversationParticipant { readonly id: string; readonly kind: 'user' | 'external' | 'assistant'; readonly role: ConversationRole; readonly joinedAt: number;
  /** Optional admitted direct-conversation display; never a role/profile override. */
  readonly name?: string; readonly avatarUrl?: string | null;
  /** Current viewer-admitted private photo metadata; possession never authorizes delivery. */
  readonly privateAvatar?: UserAvatarPresentation | null }
export interface MessagingAssistant { readonly id: string; readonly name: string; readonly description: string }
/** A named destination and current-user capabilities, never its Guardian policy or a staff directory. */
export interface MessagingSupportInbox { readonly id: string; readonly title: string; readonly canOpen: boolean; readonly canHandle: boolean; readonly assistant: boolean; readonly default: boolean }
export interface ConversationRecord {
  readonly id: string; readonly kind: ConversationKind; readonly title: string; readonly revision: number;
  readonly createdAt: number; readonly updatedAt: number; readonly archived: boolean;
  readonly owner: ConversationOwner; readonly ownerId: string | null; readonly ownerEpoch: number;
  readonly assistantId?: string | null;
  readonly assistantName?: string;
  /** Non-null means membership/name are configured by Guardian policy rather than manually editable. */
  readonly managedGroupId?: string | null;
  readonly inboxId?: string | null;
  readonly inboxTitle?: string;
  /** Canonical current assistant work only; never a simulated typing timer. */
  readonly assistantActivity?: { readonly runId: string; readonly state: 'queued' | 'thinking' | 'responding' } | null;
  /** Omitted for customers/non-reviewers; neither private drafts nor attempt details are included. */
  readonly reviewCount?: number;
  readonly participants: readonly ConversationParticipant[];
  readonly lastMessage: (DurableMessage & { readonly truncated: boolean }) | null; readonly unreadCount: number;
}
/** Explicit participant selection. start and length count UTF-16 code units including the leading @. */
export interface MessagingMention { readonly userId: string; readonly start: number; readonly length: number }
/** Sequence is the caller's visible timeline, not a hidden staff-note/global ingestion ordinal. */
export interface DurableMessage {
  readonly id: string; readonly conversationId: string; readonly sequence: number; readonly revision: number;
  readonly authorId: string; readonly authorKind: 'user' | 'external' | 'assistant';
  readonly visibility: 'conversation' | 'staff'; readonly text: string; readonly createdAt: number;
  /** Recipient acknowledgement in epoch milliseconds for either direct participant under required policy. Absence or null conveys no evidence. */
  readonly readAt?: number | null;
  readonly mentions?: readonly MessagingMention[];
  readonly editedAt: number | null; readonly deleted: boolean; readonly attachmentIds: readonly string[];
  readonly reactions: readonly { readonly emoji: string; readonly count: number; readonly selected: boolean }[];
}
export interface MessagingPage<T> { readonly items: readonly T[]; readonly hasMore: boolean; readonly nextCursor: string | null;
  /** Authorized history grant; revision orders stale responses without using a wall clock. Other/legacy pages omit it. */
  readonly history?: { readonly from: number; readonly revision: number; readonly visibility: 'conversation' | 'staff' } }
export interface MessageHistoryQuery {
  readonly before?: number; readonly after?: number; readonly limit?: number; readonly search?: string;
  /** Indexed, non-deleted public candidates only. Validate individual addresses/URLs before rendering. Cannot combine with search. */
  readonly shared?: 'attachments' | 'links' | 'emails';
}
/** A single completed voluntary membership of an ordinary group. Bounds are inclusive. */
export interface MessagingHistoryPeriod {
  readonly id: string;
  readonly title: string;
  readonly leftAt: number;
  readonly from: number;
  readonly through: number;
}
/** No live reactions. Entries changed after departure are content-free tombstones. */
export type MessagingHistoryMessage = Omit<DurableMessage, 'reactions' | 'mentions'>;
export interface MessagingHistoryPeriodQuery { readonly after?: string; readonly limit?: number }
export type MessagingHistoryMessageQuery = Pick<MessageHistoryQuery, 'before' | 'limit' | 'search'>;
export interface ConversationQuery {
  readonly after?: string;
  readonly limit?: number;
  readonly archived?: boolean;
  /** Requires floatingInbox. Omit for the ordinary inbox. Start a fresh cursor when changing filters. */
  readonly filter?: 'unread' | 'groups';
}
/** Summary-only identity. Membership, photo admission and read authority must be checked again on open. */
export interface MessagingInboxHead {
  readonly id: string;
  readonly kind: ConversationKind;
  readonly label: string;
  readonly unread: boolean;
  readonly peer?: MessagingDirectoryEntry;
}
export interface MessagingInboxSummary {
  /** Active admitted conversations with unread messages, saturated at 100 (display 99+). */
  readonly unreadCount: number;
  /** Requested active shortcuts in input order. An omitted ID is no longer displayable. */
  readonly heads: readonly MessagingInboxHead[];
  /** Still authorized but archived. Remove these shortcuts without treating local drafts as revoked. */
  readonly archivedIds?: readonly string[];
}
/** Content-free staff discovery. A queue row is not permission to fetch a transcript. */
export interface MessagingSupportQueueQuery { readonly after?: string; readonly limit?: number; readonly owner?: ConversationOwner; readonly inboxId?: string }
export interface MessagingSupportQueueItem { readonly id: string; readonly owner: ConversationOwner; readonly ownerEpoch: number; readonly createdAt: number; readonly inboxId?: string | null }
export interface MessagingCapabilities { readonly enabled: boolean; readonly directory: 'everyone' | 'contacts'; readonly canSupport: boolean; readonly maxMessageLength: number; readonly maxParticipants: number; readonly maxUploadBytes: number;
  /** Optional native, conversation-bound private images. Descriptors are never a grant. */
  readonly nativePeerAvatars?: boolean;
  /** Participant discovery is scoped to conversations.people. Send-time checks remain authoritative. */
  readonly mentions?: boolean;
  /** An omitted policy uses the original mutual consent rules. */
  readonly directReadReceipts?: DirectReadReceiptPolicy;
  /** Discovery of direct read-time support. Only mutual installations allow preference changes. */
  readonly readSharing?: boolean;
  /** Discovery only. Each past membership is authorized independently on the server. */
  readonly historyPeriods?: boolean;
  /** The server understands exact group reuse and permits ordinary groups in this scope. */
  readonly reuseMatchingGroup?: boolean;
  /** A People shortcut can open a current direct chat without duplicating an offscreen thread. */
  readonly reuseMatchingDirect?: boolean;
  /** The authorized active timeline supports indexed shared-item filters. */
  readonly sharedItems?: boolean;
  /** Supports scoped inbox filters and the compact summary projection. */
  readonly floatingInbox?: boolean;
  /** Configuration/capability, not a provider-delivery or current network-health claim. */
  readonly assistant?: boolean; readonly notifications?: boolean; readonly support?: boolean; readonly supportAssistant?: boolean;
  /** Server-derived member restriction, not a client-selected role. Old servers may omit it. */
  readonly portal?: boolean; readonly supportInboxes?: boolean; readonly directOnly?: boolean }
export interface MessagingDirectoryEntry { readonly id: string; readonly name: string; readonly avatarUrl: string | null;
  /** Null withdraws a formerly admitted photo; asset:null records an admitted removal revision. */
  readonly privateAvatar?: UserAvatarPresentation | null }
/** Current admitted conversation identities; names/avatars are presentation, never membership proof. */
export interface MessagingPerson extends MessagingDirectoryEntry { readonly kind: ConversationParticipant['kind']; readonly mentionable?: boolean }
/** Reconciles an uncertain command without returning a message body after membership removal. */
export interface MessagingReceipt { readonly requestId: string; readonly operation: string; readonly resourceId: string | null; readonly acceptedAt: number }
export interface MessagingContact { readonly id: string; readonly userId: string; readonly direction: 'incoming' | 'outgoing'; readonly state: 'pending' | 'accepted' | 'declined' | 'blocked'; readonly revision: number; readonly updatedAt: number;
  readonly name?: string; readonly avatarUrl?: string | null; readonly privateAvatar?: UserAvatarPresentation | null }
export interface MessagingApi {
  readonly assistants: {
    list(options?: MessagingReadOptions): Promise<MessagingPage<MessagingAssistant>>;
    open(id: string, input: { readonly title?: string }, options: MessagingMutationOptions): Promise<ConversationRecord>;
  };
  readonly review: import('./review-contracts').MessagingReviewApi;
  readonly attachments: MessagingAttachmentsApi;
  capabilities(): Promise<MessagingCapabilities>;
  /** Native only. Supply at most eight distinct candidate IDs, or [] for the count alone. */
  inboxSummary?(ids: readonly string[], options?: MessagingReadOptions): Promise<MessagingInboxSummary>;
  directory(query?: { readonly after?: string; readonly limit?: number; readonly search?: string }, options?: MessagingReadOptions): Promise<MessagingPage<MessagingDirectoryEntry>>;
  receipt(requestId: string, options?: MessagingReadOptions): Promise<MessagingReceipt | null>;
  readonly historyPeriods: {
    list(query?: MessagingHistoryPeriodQuery, options?: MessagingReadOptions): Promise<MessagingPage<MessagingHistoryPeriod>>;
    messages(periodId: string, query?: MessagingHistoryMessageQuery, options?: MessagingReadOptions): Promise<MessagingPage<MessagingHistoryMessage>>;
  };
  conversations: {
    list(query?: ConversationQuery, options?: MessagingReadOptions): Promise<MessagingPage<ConversationRecord>>;
    get(id: string, options?: MessagingReadOptions): Promise<ConversationRecord>;
    people(id: string, options?: MessagingReadOptions): Promise<MessagingPage<MessagingPerson>>;
    create(input: { readonly kind?: 'direct' | 'group'; readonly title?: string; readonly userIds: readonly string[];
      /** Open the oldest active ordinary group with exactly these users and the caller, or create one. The title only applies to a new group. */
      readonly reuseMatchingGroup?: boolean;
      /** Open the most recently active direct with this peer in the current admission, or create one. */
      readonly reuseMatchingDirect?: boolean }, options: MessagingMutationOptions): Promise<ConversationRecord>;
    rename(id: string, expectedRevision: number, title: string, options: MessagingMutationOptions): Promise<ConversationRecord>;
    archive(id: string, expectedRevision: number, archived: boolean, options: MessagingMutationOptions): Promise<ConversationRecord>;
    addParticipant(id: string, expectedRevision: number, userId: string, options: MessagingMutationOptions): Promise<ConversationRecord>;
    transferOwnership(id: string, expectedRevision: number, userId: string, options: MessagingMutationOptions): Promise<ConversationRecord>;
    removeParticipant(id: string, expectedRevision: number, participantId: string, options: MessagingMutationOptions): Promise<{ readonly removed: true }>;
    markRead(id: string, throughSequence: number, options: MessagingMutationOptions): Promise<{ readonly throughSequence: number; readonly unreadCount: number }>;
    /** Read only your preference and whether both current direct participants have opted in. */
    readSharing(id: string, options?: MessagingReadOptions): Promise<MessagingReadSharing>;
    /** Apply your explicit choice if your current preference revision still matches. */
    setReadSharing(id: string, enabled: boolean, expectedRevision: number, options: MessagingMutationOptions): Promise<MessagingReadSharing>;
    /** Request evidence for an individual message you sent in this direct conversation. */
    readTime(id: string, messageId: string, options?: MessagingReadOptions): Promise<MessagingReadTime>;
    takeover(id: string, expectedEpoch: number, options: MessagingMutationOptions): Promise<ConversationRecord>;
    handBack(id: string, expectedEpoch: number, owner: 'assistant' | 'triage', options: MessagingMutationOptions): Promise<ConversationRecord>;
  };
  messages: {
    get(conversationId: string, id: string, options?: MessagingReadOptions): Promise<DurableMessage>;
    list(conversationId: string, query?: MessageHistoryQuery, options?: MessagingReadOptions): Promise<MessagingPage<DurableMessage>>;
    send(conversationId: string, input: { readonly text: string; readonly mentions?: readonly MessagingMention[]; readonly attachmentIds?: readonly string[]; readonly visibility?: 'conversation' | 'staff'; readonly expectedOwnerEpoch?: number }, options: MessagingMutationOptions): Promise<DurableMessage>;
    edit(conversationId: string, id: string, expectedRevision: number, text: string, options: MessagingMutationOptions): Promise<DurableMessage>;
    remove(conversationId: string, id: string, expectedRevision: number, options: MessagingMutationOptions): Promise<DurableMessage>;
    react(conversationId: string, id: string, emoji: string, selected: boolean, options: MessagingMutationOptions): Promise<DurableMessage>;
  };
  contacts: {
    list(query?: { readonly after?: string; readonly limit?: number }, options?: MessagingReadOptions): Promise<MessagingPage<MessagingContact>>;
    request(userId: string, options: MessagingMutationOptions): Promise<MessagingContact>;
    respond(userId: string, expectedRevision: number, accept: boolean, options: MessagingMutationOptions): Promise<MessagingContact>;
    block(userId: string, options: MessagingMutationOptions): Promise<MessagingContact>;
    unblock(userId: string, options: MessagingMutationOptions): Promise<{ readonly unblocked: true }>;
  };
  support: {
    inboxes(options?: MessagingReadOptions): Promise<MessagingPage<MessagingSupportInbox>>;
    open(input: { readonly title?: string; readonly mode?: 'assistant' | 'human'; readonly inboxId?: string }, options: MessagingMutationOptions): Promise<ConversationRecord>;
    queue(query?: MessagingSupportQueueQuery, options?: MessagingReadOptions): Promise<MessagingPage<MessagingSupportQueueItem>>;
    claim(id: string, expectedEpoch: number, options: MessagingMutationOptions): Promise<ConversationRecord>;
    /** Ask for a person without selecting staff or granting transcript membership. */
    requestHuman(id: string, expectedEpoch: number, options: MessagingMutationOptions): Promise<ConversationRecord>;
  };
}
