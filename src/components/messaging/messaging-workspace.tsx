'use client';
/** Managed organism over Zero's existing parts and native facade; renders inside, not instead of, AppShell. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MessageSquare } from '../animate-ui/icons/message-square';
import { RotateCw } from '../animate-ui/icons/rotate-cw';
import { MessagingPrivateAvatar } from './messaging-private-avatar';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { cn } from '../../lib/utils';
import type { MessagingParticipant } from '../../messaging/presentation';
import type { ConversationParticipant, DurableMessage } from '../../messaging/contracts';
import type { AvatarGroupShape } from '../avatar-group/avatar-group-types';
import { useMessagingWorkspace, type UseMessagingWorkspaceOptions } from './use-messaging-workspace';
import { extensionConversation, type MessagingWorkspaceExtensions } from './workspace-extensions';
import type { WorkspaceDisplay } from './workspace-display';
import { useMessagingTranscript } from './use-messaging-transcript';
import { messagePreview, useWorkspaceTimeline } from './workspace-timeline';
import { MessagingLayout } from './messaging-layout';
import { ConversationHeader, ConversationListHeading, ConversationSeparator } from './conversation-parts';
import { WorkspaceMessage } from './workspace-message';
import { useIsMobile } from '../../hooks/use-mobile';
import { WorkspaceCalls, type MessagingCalls } from './workspace-calls';
import { WorkspaceComposer } from './workspace-composer';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import { WorkspaceInboxTools } from './workspace-inbox-tools';
import { WorkspaceInboxList } from './workspace-inbox-list';
import { WorkspacePeople } from './workspace-people';
import { useWorkspaceDrop } from './workspace-drop';
import { WorkspaceJump } from './workspace-jump';
import { WorkspaceManage } from './workspace-manage';
import { WorkspaceSupportQueue } from './workspace-support-queue';
import { WorkspaceSupportActions } from './workspace-support-actions';
import { WorkspaceReview } from './workspace-review';
import { ConversationAssistantActivity } from './conversation-activity';
import type { MessagingWorkspaceTyping } from './use-support-typing';
import { useNotificationConversation } from '../../frontend/client/notification-feedback-provider';
import { isConversationSurfaceActive } from '../../frontend/client/notification-feedback';

export interface MessagingWorkspaceProps extends UseMessagingWorkspaceOptions, MessagingWorkspaceExtensions {
  className?: string; avatarShape?: AvatarGroupShape;
  conversationId?: string;
  layout?: 'workspace' | 'conversation';
  /** Anonymous support must not publish with a surrounding signed-in user's Sync identity. */
  nativeTyping?: boolean;
  conversationOptions?: boolean;
  externalTyping?: MessagingWorkspaceTyping;
  /** Override admitted identity presentation, never membership or access checks. */
  participantFor?: (id: string) => MessagingParticipant | undefined;
  /** Optional controls for a direct header or a visible sender. Return null to leave the image inert. */
  participantActions?: (participant: MessagingParticipant, conversationId: string) => ReactNode;
  /** Visible-end acknowledges the displayed latest sequence only after focus/visibility/dwell checks. */
  readPolicy?: 'visible-end' | 'manual';
  publishTyping?: boolean;
  sidebarAction?: ReactNode;
  /** Enable supported actions and report the app's call state for this direct or group conversation. */
  calls?: (conversation: NonNullable<MessagingWorkspaceState['conversation']>) => MessagingCalls | undefined;
  headerActions?: (conversation: NonNullable<MessagingWorkspaceState['conversation']>, controller: MessagingWorkspaceController) => ReactNode;
}
/** Connect to the authorized workspace, rendering its status until the controller is ready. */
export function MessagingWorkspace(props: MessagingWorkspaceProps) {
  return <WorkspaceView {...props} {...useMessagingWorkspace(props)} />;
}

/** Internal presentation shared by the standalone workspace and the signed-in shell. */
export function WorkspaceView({ controller, state, ...props }: MessagingWorkspaceProps & {
  controller: MessagingWorkspaceController | null; state: MessagingWorkspaceState; display?: WorkspaceDisplay;
}) {
  if (!controller || state.status === 'loading') return <div role="status" className="zero-messaging-workspace-empty">Connecting to messages…</div>;
  if (state.status === 'disabled') return <div role="status" className="zero-messaging-workspace-empty">Messaging is not enabled for this application.</div>;
  if (state.status === 'error') return <div role="alert" className="zero-messaging-workspace-empty">{props.display?.inboxActions ?? props.display?.conversationActions}<p>{state.error ?? 'Messaging is unavailable.'}</p><Button onClick={() => { void controller.retry(); }}><RotateCw aria-hidden="true" />Retry messaging</Button></div>;
  return <ReadyWorkspace {...props} controller={controller} state={state} />;
}
/** Render the active projection and scope transient participant and message controls to this selection. */
function ReadyWorkspace({ controller, state, display, avatarShape, participantFor, participantActions, readPolicy = 'visible-end', publishTyping = true, sidebarAction, headerActions, calls, onPlainTextSubmit, renderAfterMessage, className, conversationId, layout = 'workspace', nativeTyping = true, conversationOptions = true, externalTyping, source }: MessagingWorkspaceProps & { display?: WorkspaceDisplay; controller: MessagingWorkspaceController; state: MessagingWorkspaceState }) {
  const [mobileView, setMobileView] = useState<'list' | 'conversation'>('list'), [localQuery, setLocalQuery] = useState(''), [supportQueue, setSupportQueue] = useState(false);
  const query = display?.query ?? localQuery, setQuery = display?.setQuery ?? setLocalQuery;
  const compact = display?.compact === true;
  useEffect(() => {
    if (state.selectedId) { setMobileView('conversation'); setLocalQuery(''); }
    else setMobileView('list');
  }, [state.selectedId]);
  useEffect(() => { if (conversationId && controller.current()) void controller.select(conversationId); }, [controller, conversationId]);
  const mobile = useIsMobile();
  const pane = display ? state.selectedId ? 'conversation' : 'list' : mobileView;
  const visible = !(compact || mobile) || layout === 'conversation' || pane === 'conversation';
  const active = visible && (display?.foreground ?? true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [startOpen, setStartOpen] = useState(false);
  const engaged = active && !historyOpen && !startOpen && !settingsId;
  const transcript = useMessagingTranscript(controller, state, engaged ? readPolicy : 'manual');
  const timeline = useWorkspaceTimeline(state.messages, state.conversations);
  useNotificationConversation(!source && state.conversation && !state.loading ? state.selectedId : null,
    () => engaged && controller.current() && isConversationSurfaceActive(transcript.viewport));
  const baseline = useRef({ id: null as string | null, last: 0, ready: false }), previous = baseline.current;
  useLayoutEffect(() => { baseline.current = { id: state.selectedId, last: state.messages.at(-1)?.sequence ?? 0, ready: !!state.conversation && !state.loading }; },
    [state.selectedId, state.messages, state.loading, state.conversation?.id]);
  const person = (id: string, display?: ConversationParticipant): MessagingParticipant => {
    const custom = participantFor?.(id); if (custom) return custom;
    const profile = state.people[id] ?? (display?.name ? { ...display, name: display.name, avatarUrl: display.avatarUrl ?? null } : undefined), kind = profile?.kind ?? (id.startsWith('assistant:') ? 'assistant' : 'user');
    const label = profile?.name ?? (id === controller.userId ? 'You' : kind === 'assistant' ? state.conversation?.assistantName ?? 'Assistant' : 'Member');
    return { id, kind, label, avatarShape, ...(profile && (profile.privateAvatar !== undefined || profile.avatarUrl)
      ? { avatar: <MessagingPrivateAvatar userId={id} label={label} privateAvatar={profile.privateAvatar} avatarUrl={profile.avatarUrl} /> } : {}) };
  };
  const title = (conversation: NonNullable<MessagingWorkspaceState['conversation']>): MessagingParticipant => {
    const peer = conversation.participants.find(row => row.id !== controller.userId);
    return conversation.kind === 'direct' && peer ? person(peer.id, peer) : { id: conversation.id, kind: conversation.kind === 'group' ? 'group' : conversation.kind === 'assistant' ? 'assistant' : 'external',
      label: conversation.title || (conversation.kind === 'group' ? 'Group conversation' : conversation.kind === 'assistant' ? 'Assistant' : 'Support'), avatarShape };
  };
  const ownRole = state.conversation?.participants.find(row => row.id === controller.userId)?.role;
  const staff = ownRole === 'staff', visibility = state.visibility;
  const needsClaim = staff && visibility === 'conversation' && (state.conversation?.owner !== 'human' || state.conversation.ownerId !== controller.userId);
  const busy = state.draft.phase === 'sending' || state.draft.phase === 'unknown';
  const selected = state.conversation;
  const identity = selected && title(selected);
  const appChat = !source && renderAfterMessage ? extensionConversation(state, controller.userId) : undefined;
  const composer = useRef<HTMLDivElement>(null);
  function appRow(message: DurableMessage) {
    if (!renderAfterMessage || !appChat || appChat.id !== message.conversationId || message.deleted || message.visibility !== 'conversation') return null;
    const edit = controller.messagePrefill(message);
    return renderAfterMessage({ conversation: appChat, message, userId: controller.userId, prefill(text) {
      // Local voice capture replaces the text composer. Hidden and unmounted rows must also fail closed.
      const field = composer.current?.querySelector('[data-slot=messaging-composer] textarea:enabled');
      return !!field?.getClientRects().length && edit(text);
    } });
  }
  const callActions = visible && selected && !state.loading && !state.capabilities?.portal
    && (selected.kind === 'direct' || selected.kind === 'group') ? calls?.(selected) : undefined;
  const actionTargets = useMemo(() => participantActions && selected && !state.loading
    ? new Set(selected.participants.filter(person => person.id !== controller.userId).map(person => person.id)) : undefined,
  [selected?.participants, participantActions, controller.userId, state.loading]);
  const queue = supportQueue && state.capabilities?.canSupport === true;
  const [inbox, setInbox] = useState<HTMLDivElement | null>(null);
  const filter = query.trim().toLowerCase();
  // Yield the optional directory stream while another panel needs network capacity.
  const showPeople = layout !== 'conversation' && !state.inboxFilter && !source && !historyOpen && !settingsId && !startOpen && !state.showArchived && !state.loadingConversations && !state.listError
    && !state.capabilities?.portal && state.capabilities?.reuseMatchingDirect && (!(compact || mobile) || !visible)
    && filter.length <= 100 && (filter || !state.conversationsCursor);
  const drop = useWorkspaceDrop({ controller, state, disabled: !engaged || !!needsClaim });
  const commandNotice = state.command && <div role={state.command.error ? 'alert' : 'status'} className="zero-messaging-workspace-notice">
      {state.command.phase === 'running' ? `${state.command.label}…` : state.command.error}
      {state.command.phase === 'unknown' && <><Button size="xs" variant="ghost" onClick={() => { void controller.checkCommand(); }}>Check pending change</Button><Button size="xs" variant="outline" onClick={() => { void controller.retryCommand(); }}>Retry original change</Button></>}
    </div>;
  return <MessagingLayout sidebarViewportRef={setInbox} {...drop} className={cn('zero-messaging-workspace', compact && 'zero-floating-single', className)} viewportRef={transcript.viewportRef}
    hideSidebar={layout === 'conversation'} mobileView={pane} onBack={layout === 'conversation' ? undefined : display?.back ?? (() => setMobileView('list'))}
    sidebarHeader={<><ConversationListHeading title={queue ? 'Support queue' : state.showArchived ? 'Archived' : compact ? 'Chats' : 'Messages'}
      action={<WorkspaceInboxTools compact={compact} actions={display?.inboxActions} controller={controller} state={state} shape={avatarShape} queue={queue}
        onToggleQueue={() => setSupportQueue(value => !value)} onHistoryOpen={setHistoryOpen} onStartOpen={setStartOpen} sidebarAction={sidebarAction} />}
      query={queue ? undefined : query} onQueryChange={queue ? undefined : setQuery} />
      {display && !queue && !state.showArchived && state.capabilities?.floatingInbox &&
        <div className="zero-inbox-filters" role="group" aria-label="Filter conversations">
          {([undefined, 'unread', 'groups'] as const).map(value =>
            <Button type="button" key={value ?? 'all'} variant="ghost" size="sm"
              aria-pressed={state.inboxFilter === value} onClick={() => controller.filterInbox(value)}>
              {value === 'unread' ? 'Unread' : value === 'groups' ? 'Groups' : 'All'}
            </Button>)}
        </div>}
      {!visible && commandNotice}</>}
    sidebar={display && (compact || mobile) && visible ? null : queue ? <WorkspaceSupportQueue controller={controller} state={state} onOpen={() => setMobileView('conversation')} /> :
      <WorkspaceInboxList controller={controller} state={state} viewport={inbox} position={display?.position} query={filter} livePresence={!source}
        onSelect={id => { setMobileView('conversation'); void controller.select(id); }}
        rows={state.conversations.map((conversation, index) => ({
          id: conversation.id, participant: title(conversation), unreadCount: conversation.unreadCount,
          preview: messagePreview(conversation.lastMessage),
          authorLabel: conversation.lastMessage?.authorId === controller.userId && !conversation.lastMessage.deleted ? 'You' : undefined,
          channelLabel: conversation.kind === 'assistant' ? 'AI assistant' : conversation.kind === 'group' ? 'Group'
            : conversation.kind === 'support' ? conversation.inboxTitle ?? 'Support' : undefined,
          updatedAtLabel: timeline.updated[index],
        }))}>
        {showPeople && <WorkspacePeople requests={!!display} key={filter} controller={controller} state={state} shape={avatarShape} query={filter} />}
      </WorkspaceInboxList>}
    header={<>{selected && identity ? <ConversationHeader key={selected.id} participant={identity} livePresence={!source}
      compactStatus={selected.kind === 'direct' && !selected.archived}
      avatarActions={selected.kind === 'direct' && actionTargets?.has(identity.id)
        ? participantActions?.(identity, selected.id) : undefined}
      subtitle={selected.archived ? 'Archived conversation' : callActions ? 'Private chat' : 'Private conversation'}
      actions={<>
        {callActions && <WorkspaceCalls calls={callActions} conversationId={selected.id} controller={controller} />}
        <WorkspaceSupportActions controller={controller} state={state} />
        {conversationOptions && !state.capabilities?.portal && <>
          <WorkspaceReview key={selected.id} controller={controller} state={state} />
          <WorkspaceManage controller={controller} state={state} shape={avatarShape} peerLabel={identity.label} onPanel={setSettingsId} connected={!source} />
        </>}
        {headerActions?.(selected, controller)}
      </>} /> : <span>{state.loading ? 'Loading conversation…' : 'Messages'}</span>}{display?.conversationActions}</>}
    composer={selected ? <div ref={composer} className="zero-messaging-composer-content">{staff && <label className="zero-messaging-workspace-note"><Checkbox checked={visibility === 'staff'} disabled={busy || !!state.uploads.length} onCheckedChange={checked => controller.setVisibility(checked === true ? 'staff' : 'conversation', selected.id)} />Private team note</label>}
      {needsClaim && <p className="zero-messaging-workspace-notice" role="status">Take ownership before sending a public support reply. Private notes remain separate.</p>}
      {visibility === 'conversation' && <ConversationAssistantActivity activity={selected.assistantActivity ? { ...selected.assistantActivity, label: selected.assistantName ?? 'Assistant' } : null} />}
      {state.uploadError && <p role="alert" className="zero-messaging-workspace-notice">{state.uploadError}</p>}
      <WorkspaceComposer key={`${selected.id}:${visibility}`} controller={controller} state={state} visibility={visibility} disabled={selected.archived || needsClaim}
        onPlainTextSubmit={source ? undefined : onPlainTextSubmit} nativeTyping={nativeTyping} externalTyping={externalTyping} active={display ? engaged : active} publish={publishTyping && engaged} participantFor={person} /></div> : undefined}>
    {state.error && <div role="alert" className="zero-messaging-workspace-notice">{state.error}<Button size="sm" variant="ghost" onClick={() => { void controller.retry(); }}>Retry conversation</Button></div>}
    {visible && commandNotice}
    {!selected && !state.loading && !state.error && <div className="zero-messaging-workspace-empty"><MessageSquare aria-hidden="true" /><p>{state.capabilities?.portal ? 'Select a conversation or start a new message to an available team.' : 'Select a conversation'}</p></div>}
    {state.loading && <p role="status">Loading messages…</p>}
    {state.hasOlder && <Button size="sm" variant="ghost" disabled={state.loadingOlder} onClick={() => { void controller.older(); }}>{state.loadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}</Button>}
    {state.messages.map((message, index) => {
      const entry = timeline.entries[index]!, participant = person(message.authorId);
      const canShowActions = !entry.continuation && !message.deleted && selected?.id === message.conversationId
        && participant.id === message.authorId && actionTargets?.has(message.authorId);
      return <div key={message.id} data-continuation={entry.continuation || undefined}>
        {entry.day && <ConversationSeparator>{entry.day}</ConversationSeparator>}
        <WorkspaceMessage message={message} controller={controller} participant={participant} timeline={entry}
          avatarActions={canShowActions ? participantActions?.(participant, message.conversationId) : undefined}
          enter={previous.ready && previous.id === message.conversationId && message.sequence > previous.last} />
        {appChat && appRow(message)}
      </div>;
    })}
    <div ref={transcript.endRef} className="zero-messaging-workspace-end" />
    {selected && (state.hasNewer || !transcript.following) && <WorkspaceJump viewport={transcript.viewport}
      count={transcript.newCount} hasNewer={state.hasNewer} onJump={transcript.latest} />}
    {state.readError && <p role="status" className="zero-messaging-workspace-notice">{state.readError}<Button size="xs" variant="ghost" onClick={transcript.retryRead}>Retry read confirmation</Button></p>}
  </MessagingLayout>;
}
