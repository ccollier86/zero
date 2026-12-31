'use client';

/** Keep one authorized owner above route changes. The outlet moves the interactive view. */
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAuthorizationScopeBoundary } from '../../frontend/client/authorization-scope-hooks';
import { useClientMaybe } from '../../frontend/client/client-context';
import { useMediaQuery } from '../../hooks/use-media-query';
import { WorkspaceView, type MessagingWorkspaceProps } from './messaging-workspace';
import { useMessagingWorkspace } from './use-messaging-workspace';
import { useFloatingInbox } from './floating-inbox';
import { FloatingShell, useChatForeground, type FloatingMode } from './floating-shell';
import type { InboxPosition } from './workspace-display';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';

export interface MessagingLauncher {
  openInbox(): void;
  openConversation(id: string): void;
  /** Fill the active empty direct/group composer. Returns false when unavailable. Never queues a future edit. */
  prefill?(text: string): boolean;
}

export interface MessagingHostProps extends Omit<MessagingWorkspaceProps,
  'source' | 'scopeKey' | 'userId' | 'layout' | 'nativeTyping' | 'externalTyping' | 'guardNavigation' | 'continuity'> {
  children: ReactNode;
  enabled?: boolean;
  /** Use the app router and its own navigation guards. The dock stays open until the outlet mounts. */
  onOpenPage?: (conversationId?: string) => unknown;
  /** Additional CSS distance above the bottom safe edge, for example a persistent navigation bar. */
  bottomOffset?: string;
}

interface HostContext {
  mount: (node: HTMLDivElement | null) => void;
  launcher: Required<MessagingLauncher>;
}
const Host = createContext<HostContext | null>(null);

/** Open a notification target without requiring a Messages route. */
export function useMessagingLauncher(): Required<MessagingLauncher> {
  const host = useContext(Host);
  if (!host) throw new Error('useMessagingLauncher requires a MessagingHost.');
  return host.launcher;
}

/** Optional route outlet. Mount once, in place of the standalone MessagingWorkspace. */
export function MessagingPage({ className }: { className?: string }) {
  const host = useContext(Host);
  if (!host) throw new Error('MessagingPage requires a MessagingHost.');
  return <div ref={host.mount} className={className} data-slot="messaging-page" />;
}

/** One pending navigation hint per authority boundary. Never move a callback across sign-in. */
interface LauncherBinding {
  current?: Required<MessagingLauncher>;
  pending?: string | null;
}

interface SessionProps extends Omit<MessagingHostProps, 'children' | 'enabled'> {
  outlet: HTMLDivElement | null;
  commands: LauncherBinding;
}

export function MessagingHost({ children, enabled = true, ...props }: MessagingHostProps) {
  const client = useClientMaybe();
  const boundary = useAuthorizationScopeBoundary(client);
  const [outlet, mount] = useState<HTMLDivElement | null>(null);
  const user = client?.user?.userId;
  const session = JSON.stringify([boundary.key, user, props.maxMessages, enabled]);
  const commands = useMemo<LauncherBinding>(() => ({}), [session]);
  const context = useMemo<HostContext>(() => ({ mount, launcher: {
    openInbox() {
      if (commands.current) commands.current.openInbox();
      else commands.pending = null;
    },
    prefill(text) { return commands.current?.prefill(text) ?? false; },
    openConversation(id) {
      if (commands.current) commands.current.openConversation(id);
      else if (id) commands.pending = id;
    },
  } }), [commands]);
  return <Host.Provider value={context}>
    {children}
    {enabled && user && boundary.ready && <Session key={session}
      {...props} outlet={outlet} commands={commands} />}
  </Host.Provider>;
}

function Session(props: SessionProps) {
  const { controller, state } = useMessagingWorkspace({ maxMessages: props.maxMessages, guardNavigation: false, continuity: true });
  if (!controller || state.capabilities?.portal || state.status === 'disabled') return null;
  return <Dock {...props} controller={controller} state={state} />;
}

function Dock({ outlet, commands, conversationId, controller, state, onOpenPage, bottomOffset, ...props }:
  SessionProps & { controller: MessagingWorkspaceController; state: MessagingWorkspaceState }) {
  const context = useContext(Host);
  const [mode, setMode] = useState<FloatingMode>('closed');
  const [query, setQuery] = useState('');
  const position = useRef<InboxPosition>({ top: 0 }).current;
  const phone = useMediaQuery('(max-width: 767px), (max-height: 28rem)', { initializeWithValue: true });
  const modern = !!state.capabilities?.floatingInbox && !!controller.source.watchInboxSummary;
  const { heads, count, move } = useFloatingInbox(controller, state.status === 'ready' && !outlet, modern);
  const selected = state.selectedId;
  const open = !outlet && mode !== 'closed';
  const modal = open && (phone || mode === 'expanded');
  const compact = !outlet && mode !== 'expanded';
  const foreground = useChatForeground(modal, !!outlet);
  const needsInbox = !!outlet || open && (!compact || !selected) || !modern && state.status === 'ready';
  useLayoutEffect(() => {
    controller.showInbox(needsInbox);
  }, [controller, needsInbox, state.status]);

  // Closing removes only the shortcut. A confirmed send, draft or pending change remains controller-owned.
  function leave(next: FloatingMode, close = false) {
    if (!controller.current()) return;
    const conversation = controller.getSnapshot().conversation;
    const id = conversation?.archived ? undefined : conversation?.id;
    move(close ? undefined : id, close ? id : undefined);
    void controller.select(null);
    setMode(next);
  }
  function restore(id: string) {
    if (!id || !controller.current() || controller.getSnapshot().status !== 'ready') return;
    const previousChat = controller.getSnapshot().conversation;
    const current = previousChat?.archived ? undefined : previousChat?.id;
    move(current, id);
    void controller.select(id);
    if (!outlet) setMode('dock');
  }
  const previous = useRef(outlet);
  useLayoutEffect(() => {
    if (outlet) setMode('closed');
    else if (previous.current) leave('closed');
    previous.current = outlet;
  }, [outlet]);
  useLayoutEffect(() => {
    if (selected && (open || outlet)) move(undefined, selected);
    // A delayed create receipt must never start a transcript behind a closed launcher.
    if (selected && !outlet && !open) void controller.select(null);
  }, [controller, selected, open, outlet]);
  useLayoutEffect(() => {
    if (state.status !== 'ready') return;
    commands.current = {
      openInbox: () => leave(outlet ? 'closed' : 'dock'), openConversation: restore,
      prefill: text => !!(outlet || open) && controller.prefill(text, selected),
    };
    const pending = commands.pending;
    delete commands.pending;
    if (pending === null) commands.current.openInbox();
    else if (pending) commands.current.openConversation(pending);
    return () => { delete commands.current; };
  });
  const consumed = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!conversationId) consumed.current = undefined;
    else if (state.status === 'ready' && consumed.current !== conversationId) {
      consumed.current = conversationId;
      restore(conversationId);
    }
  }, [conversationId, state.status]);
  const back = () => leave(outlet ? 'closed' : mode === 'expanded' ? 'expanded' : 'dock');
  const display = { compact, foreground, query, setQuery, position, back };
  if (outlet) return createPortal(<WorkspaceView {...props} controller={controller} state={state} display={display} />, outlet);
  if (state.status === 'loading') return null;
  return <FloatingShell mode={mode} modal={modal} selected={selected} count={count} heads={heads}
    bottomOffset={bottomOffset} restore={restore} remove={id => move(undefined, id)}
    inbox={back} minimize={() => leave('closed')} close={() => leave('closed', true)}
    expand={onOpenPage ? () => { void Promise.resolve().then(() => onOpenPage(selected ?? undefined)).catch(() => {}); }
      : phone ? undefined : () => setMode(mode === 'expanded' ? 'dock' : 'expanded')}
    view={actions => <Host.Provider value={context}>
      <WorkspaceView {...props} controller={controller} state={state} display={{ ...display, ...actions }} />
    </Host.Provider>} />;
}
