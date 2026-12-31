/** Actual public AppProvider/SDK/Sync/typing path over an isolated native Zero server. Synthetic identities only. */
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from '../../frontend/client/app-provider';
import { createClient } from '../../frontend/client/sdk';
import type { MessagingCall } from './workspace-calls';
import { MessagingHost, MessagingPage, useMessagingLauncher } from './messaging-host';
import { modals } from '../../modals';
import type { MessagingWorkspaceExtensions } from './workspace-extensions';
import { MessagingWorkspace } from './messaging-workspace';
import { SupportChat } from './support-chat';
import { NotificationProvider, useNotificationContext } from '../../frontend/client/notification-provider';
import { useNotificationSounds } from '../../frontend/client/notification-feedback-provider';
import { useGuardianPresence } from '../../frontend/client/guardian-presence-hooks';
import { useClientMaybe } from '../../frontend/client/client-context';
import { NotificationSoundSettings } from '../profile-settings/notification-sound-settings';
import { UserPresenceSettings } from '../profile-settings/user-presence-settings';
import { Toaster } from '../ui/sonner';
function Preferences() {
  const user = useClientMaybe()?.user, live = useGuardianPresence();
  const observation = user && live.observations[user.userId];
  return <div className="profile-settings">
    <span data-testid="observed-status">{observation && !observation.stale && observation.status}</span>
    <UserPresenceSettings /><NotificationSoundSettings />
  </div>;
}
function SoundControls() {
  const sounds = useNotificationSounds();
  const { notifications } = useNotificationContext();
  return <div><button onClick={sounds.unlock}>Enable test sounds</button><span data-testid="sound-status">{sounds.status}</span>
    <span data-testid="notice-count">{notifications.length}</span>
    <button onClick={() => sounds.setMuted(!sounds.muted)}>{sounds.muted ? 'Unmute test sounds' : 'Mute test sounds'}</button></div>;
}
function OpenInbox({ extensions }: { extensions?: boolean }) {
  const messages = useMessagingLauncher(), client = useClientMaybe();
  return <><button onClick={messages.openInbox}>Open inbox</button>
    {extensions && <button onClick={() => messages.prefill('/action launcher')}>Prefill from launcher</button>}
    <button onClick={() => { void client?.logout(); }}>End session</button></>;
}
/** A synthetic app supplies scoped call events without connecting to a provider. */
function FixtureWorkspace({ query }: { query: URLSearchParams }) {
  const [current, setCurrent] = useState<MessagingCall>();
  const [page, setPage] = useState(false);
  const [enabled, setEnabled] = useState(!query.has('disabled'));
  const extensions: MessagingWorkspaceExtensions = query.has('extensions') ? {
    onPlainTextSubmit({ text, signal, requestId, conversation, userId }) {
      signal.throwIfAborted();
      if (!requestId || !userId || !conversation.id) throw new Error('Missing context.');
      if (text === '/fail') throw new Error('Synthetic private details');
      return text.startsWith('/action ') ? 'handled' : 'pass';
    },
    renderAfterMessage: ({ prefill, message, conversation }) => message.text === 'Extension marker'
      ? <button onClick={() => prefill('/action ' + conversation.kind)}>Use app action</button> : null,
  } : {};
  if (query.has('floating')) return <MessagingHost {...extensions} enabled={enabled}
    conversationId={query.get('conversation') ?? undefined} readPolicy={query.has('manual') ? 'manual' : 'visible-end'}
    onOpenPage={query.has('page') ? () => setPage(true) : query.has('blocked') ? () => Promise.reject(new Error('Blocked')) : undefined}
    calls={query.has('calls') ? () => ({ current,
      audio: conversationId => setCurrent({ conversationId, kind: 'audio', status: 'missed' }),
      video: conversationId => setCurrent({ conversationId, kind: 'video', status: 'ongoing', durationSeconds: 65 }),
    }) : undefined}>
    <div style={{ display:'flex', flexDirection:'column', height:'100%', minHeight:0 }}>
      <div><input aria-label="Project notes" />
        <button onClick={() => setEnabled(!enabled)}>Toggle messaging</button>
        <button onClick={() => setPage(!page)}>Toggle page</button>
        <button onClick={() => { void modals.confirm({ title: 'Keep working?', description: 'Synthetic cover' }); }}>Cover chat</button>
        <OpenInbox extensions={query.has('extensions')} />
      </div>
      {page && <MessagingPage />}
    </div>
  </MessagingHost>;
  return <MessagingWorkspace {...extensions} publishTyping={!query.has('quiet')}
    avatarShape={query.has('rounded') ? 'rounded' : undefined}
    calls={query.has('calls') ? () => ({
      current,
      audio: conversationId => setCurrent({ conversationId, kind: 'audio', status: 'missed' }),
      video: conversationId => setCurrent({ conversationId, kind: 'video', status: 'ongoing', durationSeconds: 65 }),
    }) : undefined}
    headerActions={conversation => current?.conversationId === conversation.id && current.status === 'ongoing'
      ? <button onClick={() => setCurrent({ ...current, status: 'ended', durationSeconds: 87 })}>End test call</button> : null} readPolicy={query.has('manual') ? 'manual' : 'visible-end'}
      participantActions={query.has('actions') ? (person, id) => <button type="button" data-thread={id}>View {person.label}</button> : undefined} />;
}
/** Mount only the requested synthetic variant with the real provider and optional participant slot. */
async function mount() {
  const query = new URLSearchParams(location.search);
  if (location.pathname === '/support') { createRoot(document.getElementById('root')!).render(<StrictMode><SupportChat entry="website" mode="human" /></StrictMode>); return; }
  const client = createClient({ url: location.origin, auth: true, presence: true, stateSync: query.has('sync'), autoConnect: false });
  await client.login(query.get('user') === 'peer' ? 'workspace-peer' : query.get('user') === 'other' ? 'workspace-other' : 'workspace-admin', 'Synthetic-workspace-password-123');
  client.connect();
  createRoot(document.getElementById('root')!).render(<StrictMode><AppProvider timeZone={query.get('zone') ?? undefined} url={location.origin} tables={{}} auth notificationSounds={query.has('sounds')}>
    <NotificationProvider>{query.has('sounds') && <SoundControls />}
      {query.has('preferences') ? <Preferences />
        : <FixtureWorkspace query={query} />}<Toaster /></NotificationProvider>
  </AppProvider></StrictMode>);
}
void mount().catch(() => { document.getElementById('root')!.textContent = 'Synthetic workspace could not start.'; });
