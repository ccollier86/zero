/** Browser-safe messaging workspace, composable parts and native typing/presence integration. */
export { MessagingHost, MessagingPage, useMessagingLauncher, type MessagingLauncher, type MessagingHostProps } from './messaging-host';
export { MessagingLayout, type MessagingLayoutProps } from './messaging-layout';
export { ConversationList, ConversationListHeading, ConversationHeader, ConversationSeparator, type ConversationListProps, type ConversationListHeadingProps, type ConversationHeaderProps } from './conversation-parts';
export { MessageBubble, NativeMessageBubble, MessageDeliveryIndicator, type MessageBubbleProps, type NativeMessageBubbleProps, type MessageDeliveryIndicatorProps } from './message-bubble';
export { ConversationTypingIndicator, ConversationAssistantActivity, type ConversationTypingIndicatorProps, type ConversationAssistantActivityProps } from './conversation-activity';
export { MessagingComposer, type MessagingComposerProps, type MessagingComposerFile } from './messaging-composer';
export { useConversationTyping, type UseConversationTypingOptions, type UseConversationTypingReturn } from './use-conversation-typing';
export { useMessagingTyping } from './use-messaging-typing';
export { useMessagingPresence } from './use-messaging-presence';
export { MessagingLiveError } from '../../messaging/live-error';
export type {
  MessagingPlainTextSubmitContext, MessagingPlainTextSubmit, MessagingAfterMessageContext, MessagingWorkspaceExtensions,
} from './workspace-extensions';
export type { MessagingCall, MessagingCalls } from './workspace-calls';
export { MessagingWorkspace, type MessagingWorkspaceProps } from './messaging-workspace';
export { SupportChat, type SupportChatProps } from './support-chat';
export { useSupportTyping, type MessagingWorkspaceTyping } from './use-support-typing';
export { useMessagingWorkspace, type UseMessagingWorkspaceOptions } from './use-messaging-workspace';
export { MessagingWorkspaceController } from './messaging-workspace-controller';
export type { MessagingWorkspaceState, MessagingWorkspaceDraft, MessagingWorkspaceUpload, MessagingWorkspaceControllerOptions } from './workspace-state';
export type { MessagingMention } from '../../messaging/contracts';
export { conversationActivityLabel, conversationActivityMembers, type ConversationActivityMember } from '../../messaging/activity';
export type * from '../../messaging/presentation';
