/** Actual public AppProvider/SDK/Sync/typing path over an isolated native Zero server. Synthetic identities only. */
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from '../../frontend/client/app-provider';
import { createClient } from '../../frontend/client/sdk';
import type { MessagingCall } from './workspace-calls';
import { MessagingWorkspace } from './messaging-workspace';
import { SupportChat } from './support-chat';
import { NotificationProvider, useNotificationContext } from '../../frontend/client/notification-provider';
import { useNotificationSounds } from '../../frontend/client/notification-feedback-provider';
import { Toaster } from '../ui/sonner';
function SoundControls() {
  const sounds = useNotificationSounds();
  const { notifications } = useNotificationContext();
  return <div><button onClick={sounds.unlock}>Enable test sounds</button><span data-testid="sound-status">{sounds.status}</span>
    <span data-testid="notice-count">{notifications.length}</span>
    <button onClick={() => sounds.setMuted(!sounds.muted)}>{sounds.muted ? 'Unmute test sounds' : 'Mute test sounds'}</button></div>;
}
/** A synthetic app supplies scoped call events without connecting to a provider. */
function FixtureWorkspace({ query }: { query: URLSearchParams }) {
  const [current, setCurrent] = useState<MessagingCall>();
  return <MessagingWorkspace publishTyping={!query.has('quiet')}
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
  const client = createClient({ url: location.origin, auth: true, presence: true, autoConnect: false });
  await client.login(query.get('user') === 'peer' ? 'workspace-peer' : query.get('user') === 'other' ? 'workspace-other' : 'workspace-admin', 'Synthetic-workspace-password-123');
  client.connect();
  createRoot(document.getElementById('root')!).render(<StrictMode><AppProvider url={location.origin} tables={{}} auth notificationSounds={query.has('sounds')}>
    <NotificationProvider>{query.has('sounds') && <SoundControls />}<FixtureWorkspace query={query} /><Toaster /></NotificationProvider>
  </AppProvider></StrictMode>);
}
void mount().catch(() => { document.getElementById('root')!.textContent = 'Synthetic workspace could not start.'; });
