/** Server-only additions preserve streamed download without making server byte streams a browser JSON contract. */
import type { MessagingApi, MessagingReadOptions } from './contracts';
import type { ServerMessagingAttachmentsApi } from './attachment-contracts';
export interface MessagingServerApi extends MessagingApi {
  readonly attachments: ServerMessagingAttachmentsApi;
  /** Recheck up to 12 visible notification IDs for the current user against
   * existing cursors. Requires markReadOnCursor and messaging write access.
   * No per-ID results, delivery callbacks, cursor writes or receipt disclosure. */
  readonly reconcileNotificationReads?: (notificationIds: readonly string[], options?: MessagingReadOptions) => Promise<void>;
  readonly inboxSummary: NonNullable<MessagingApi['inboxSummary']>;
}
