/** Browser-safe SDK additions. Watches carry authorized bounded projections, never table access or authority selectors. */
import type { ConversationQuery, ConversationRecord, DurableMessage, MessageHistoryQuery, MessagingApi, MessagingPage, MessagingContact, MessagingDirectoryEntry, MessagingPerson, MessagingSupportQueueItem, MessagingSupportQueueQuery } from './contracts';
import type { BrowserMessagingAttachmentsApi } from './attachment-contracts';
import type { MessagingInboxSummary } from './contracts';
import type { MessagingHistoryPeriod, MessagingHistoryPeriodQuery, MessagingHistoryMessage, MessagingHistoryMessageQuery, MessagingReadTime } from './contracts';
export type MessagingConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'unavailable';
export interface MessagingWatchOptions<Q> { readonly query?: Q; readonly signal?: AbortSignal; onError?(error: unknown): void; onConnection?(state: MessagingConnectionState): void }
export interface MessagingClient extends Omit<MessagingApi, 'attachments'> {
  readonly attachments: BrowserMessagingAttachmentsApi;
  clear(): void;
  /** Subscribe to one authorized compact projection for up to eight shortcut IDs and the badge. */
  watchInboxSummary?(ids: readonly string[], listener: (value: MessagingInboxSummary) => void, options?: MessagingWatchOptions<never>): () => void;
  /** Subscribe only while the sender is inspecting a message. Null withdraws any previous timestamp. */
  watchReadTime?(conversationId: string, messageId: string, listener: (value: MessagingReadTime) => void, options?: MessagingWatchOptions<never>): () => void;
  /** Scoped read-only projections. A live conversation subscription cannot grant historical access. */
  watchHistoryPeriods?(listener: (page: MessagingPage<MessagingHistoryPeriod>) => void, options?: MessagingWatchOptions<MessagingHistoryPeriodQuery>): () => void;
  watchHistoryMessages?(periodId: string, listener: (page: MessagingPage<MessagingHistoryMessage>) => void, options?: MessagingWatchOptions<MessagingHistoryMessageQuery>): () => void;
  watchConversations(listener: (page: MessagingPage<ConversationRecord>) => void, options?: MessagingWatchOptions<ConversationQuery>): () => void;
  watchMessages(conversationId: string, listener: (page: MessagingPage<DurableMessage>) => void, options?: MessagingWatchOptions<MessageHistoryQuery>): () => void;
  watchContacts(listener: (page: MessagingPage<MessagingContact>) => void, options?: MessagingWatchOptions<{ after?: string; limit?: number }>): () => void;
  /** Optional for legacy/custom facades; the native SDK keeps an open picker current. */
  watchDirectory?(listener: (page: MessagingPage<MessagingDirectoryEntry>) => void, options?: MessagingWatchOptions<{ after?: string; limit?: number; search?: string }>): () => void;
  /** Full admitted identities, independently refreshed when photos change without a conversation edit. */
  watchPeople?(conversationId: string, listener: (page: MessagingPage<MessagingPerson>) => void, options?: MessagingWatchOptions<never>): () => void;
  watchSupportQueue(listener: (page: MessagingPage<MessagingSupportQueueItem>) => void, options?: MessagingWatchOptions<MessagingSupportQueueQuery>): () => void;
  watchReview(conversationId: string, listener: (page: MessagingPage<import('./review-contracts').MessagingReviewItem>) => void, options?: MessagingWatchOptions<{ after?: string; limit?: number }>): () => void;
}
export type * from './contracts';
export type * from './attachment-contracts';
export type * from './review-contracts';
export { createSupportChatClient, forgetExpiredSupportChat } from './visitor-client';
export type { SupportChatClient, SupportChatConnectOptions } from './visitor-client';
