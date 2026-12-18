'use client';
/** Present membership controls and open a separate group from a private conversation. */
import { useEffect, useState } from 'react';
import { WorkspaceReadSharing } from './workspace-read-times';
import { WorkspaceSearch } from './workspace-search';
import { Search } from '../animate-ui/icons/search';
import { Users } from '../animate-ui/icons/users';
import { ArrowLeft } from '../animate-ui/icons/arrow-left';
import { WorkspacePeerStart } from './workspace-start';
import { Settings } from '../animate-ui/icons/settings';
import { useNotificationFeedbackMaybe } from '../../frontend/client/notification-feedback-provider';
import { MUTE_LIMIT } from '../../frontend/client/notification-sound-policy';
import { Switch } from '../ui/switch';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Popover, PopoverContent, PopoverTrigger, PopoverViewport } from '../popover';
import { ScrollArea } from '../ui/scroll-area';
import { modals } from '../../modals';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import type { MessagingDirectoryEntry } from '../../messaging/contracts';
import type { AvatarGroupShape } from '../avatar-group/avatar-group-types';
import { MessagingAvatar } from './messaging-avatar';
import { MessagingPrivateAvatar } from './messaging-private-avatar';
import { useChatPopover } from './use-chat-popover';
/** Share the chat boundary and scope the directory to the conversation that opened it. */
export function WorkspaceManage({ controller, state, shape, peerLabel, connected, onPanel }: {
  controller: MessagingWorkspaceController;
  state: MessagingWorkspaceState;
  shape?: AvatarGroupShape;
  peerLabel?: string;
  connected?: boolean;
  onPanel: (id: string | null) => void;
}) {
  const contentProps = useChatPopover();
  const [panel, setPanel] = useState<'settings' | 'group' | 'search'>('settings');
  const starting = panel === 'group', searching = panel === 'search';
  const conversation = state.conversation!;
  const [open, setOpen] = useState(false), [edit, setEdit] = useState<{ id: string; value: string } | null>(null), [query, setQuery] = useState('');
  const [people, setPeople] = useState<readonly MessagingDirectoryEntry[]>([]);
  const sounds = useNotificationFeedbackMaybe();
  const mute = (key: 'mutedPeople' | 'mutedConversations', id: string, label: string) => {
    if (!connected || !sounds?.enabled || !state.capabilities?.notifications || state.capabilities.portal) return null;
    const list = sounds.settings[key] ?? [], checked = list.includes(id);
    const full = !checked && list.length >= MUTE_LIMIT;
    return <label className="flex items-center justify-between gap-2 text-sm py-1">
      {key === 'mutedPeople' ? <span>Mute<small className="whitespace-nowrap">Across chats</small></span> : label}
      <Switch aria-label={label} checked={checked} disabled={!sounds.ready || full}
        onCheckedChange={value => {
          if (!controller.current() || controller.getSnapshot().selectedId !== conversation.id) return;
          sounds.update({ [key]: value ? [...list, id] : list.filter(value => value !== id) });
        }} />
      {full && <small>Mute limit reached</small>}
    </label>;
  };
  const own = conversation.participants.find(row => row.id === controller.userId), configured = !!conversation.managedGroupId;
  const owner = own?.role === 'owner', staff = own?.role === 'staff', busy = !!state.command && state.command.phase !== 'rejected';
  const peer = conversation.kind === 'direct' && !conversation.archived && own && !state.loading
    && state.capabilities?.reuseMatchingGroup === true && !state.capabilities.directOnly && !state.capabilities.portal && state.capabilities.maxParticipants >= 3
    ? conversation.participants.find(row => row.kind === 'user' && row.id !== controller.userId) : undefined;
  const canAdd = owner && !configured && conversation.kind === 'group' && !conversation.archived
    && !!state.capabilities && !state.capabilities.directOnly && !state.capabilities.portal
    && conversation.participants.length < state.capabilities.maxParticipants;
  useEffect(() => {
    if (!open) return;
    onPanel(conversation.id);
    return () => onPanel(null);
  }, [open, conversation.id, onPanel]);
  const title = edit?.id === conversation.id ? edit.value : conversation.title;
  useEffect(() => {
    if (!open || searching || !canAdd) return;
    const abort = new AbortController(); let stop: (() => void) | undefined; setPeople([]);
    const receive = (page: { items: readonly MessagingDirectoryEntry[] }) => { if (!abort.signal.aborted && controller.current()) setPeople(page.items); };
    const failed = () => { if (!abort.signal.aborted && controller.current()) setPeople([]); };
    const timer = setTimeout(() => {
      if (abort.signal.aborted || !controller.current()) return;
      try {
        if (controller.source.watchDirectory) stop = controller.source.watchDirectory(receive, { signal: abort.signal, query: { search: query, limit: 50 }, onError: failed });
        else void controller.source.directory({ search: query, limit: 50 }, { signal: abort.signal }).then(receive).catch(failed);
      } catch { failed(); }
    }, 180);
    return () => { clearTimeout(timer); abort.abort(); stop?.(); };
  }, [controller, open, searching, canAdd, conversation.id, query]);
  const destructive = async (action: 'archive' | 'remove' | 'transfer', value: string | undefined, label: string, trigger: HTMLElement) => {
    const id = conversation.id;
    if (!await modals.confirm({ title: label, description: action === 'archive' ? 'The conversation and its retained messages are preserved. You can restore it from Archived.'
      : action === 'transfer' ? 'The selected member becomes the group owner. Your own membership is retained.' : value === controller.userId && state.capabilities?.historyPeriods
        ? 'This ends your live access. Messages from your time here remain read-only in Past groups.'
        : 'This ends access to the group and its past membership periods. Previously sent messages stay in the group.',
      confirmLabel: label, variant: action === 'transfer' ? 'default' : 'destructive', trigger })) return;
    if (controller.current() && controller.getSnapshot().selectedId === id) { setOpen(false); await controller.manage(action, value); }
  };
  const takeover = async (trigger: HTMLElement) => {
    const id = conversation.id;
    if (conversation.owner === 'human' && !await modals.confirm({ title: 'Take over this support request?', description: 'Another person currently owns this chat. Their old ownership state can no longer send a public reply after you take over.', confirmLabel: 'Take ownership', trigger })) return;
    if (controller.current() && controller.getSnapshot().selectedId === id) { setOpen(false); await controller.manage('takeover'); }
  };
  return <Popover open={open} onOpenChange={value => { setOpen(value); if (!value) setPanel('settings'); }}><PopoverTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Conversation options"><Settings aria-hidden="true" /></Button></PopoverTrigger>
    <PopoverContent {...contentProps} align="end" className="zero-messaging-start" aria-label={searching ? 'Search messages' : starting && peer ? 'Start a group' : 'Conversation settings'}>
      {searching ? null : starting && peer ? <div className="zero-messaging-group-heading">
        <Button size="icon-sm" variant="ghost" aria-label="Back to conversation settings" onClick={() => setPanel('settings')}><ArrowLeft aria-hidden="true" /></Button>
        <h3>Start a group</h3>
      </div> : <h3>Conversation settings</h3>}
      {searching ? <WorkspaceSearch controller={controller} state={state} onBack={() => setPanel('settings')} /> : <PopoverViewport className="zero-messaging-start-body" style={{ maxHeight: 'min(36rem, calc(var(--radix-popover-content-available-height, 100dvh) - 4rem))' }}>
      {starting && peer ? <WorkspacePeerStart controller={controller} state={state} shape={shape} onStarted={() => setOpen(false)}
        direct={{ id: conversation.id, peerId: peer.id, name: peerLabel ?? state.people[peer.id]?.name ?? peer.name ?? 'your contact' }} /> : <>
      <Button type="button" className="zero-messaging-new-group" variant="ghost" onClick={() => setPanel('search')}>
        <Search aria-hidden="true" />Search messages
      </Button>
      {mute('mutedConversations', conversation.id, 'Mute conversation')}
      {peer && <Button type="button" className="zero-messaging-new-group" variant="secondary" disabled={busy} onClick={() => setPanel('group')}>
        <Users aria-hidden="true" />Start a group
      </Button>}
      {open && conversation.kind === 'direct' && state.live === 'connected' && state.capabilities?.readSharing &&
        <WorkspaceReadSharing key={conversation.revision} controller={controller} conversationId={conversation.id} revision={conversation.revision} />}
      {configured && <p className="zero-messaging-workspace-hint">Membership and name are managed by organization policy.</p>}
      {owner && !configured && <><Input aria-label="Conversation name" value={title} maxLength={200} disabled={busy} onChange={event => setEdit({ id: conversation.id, value: event.target.value })} />
        <Button size="sm" variant="outline" disabled={busy || title === conversation.title} onClick={() => { void controller.manage('rename', title).then(() => { if (controller.current() && !controller.getSnapshot().command) setEdit(null); }); }}>Save conversation name</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={event => { void destructive('archive', undefined, conversation.archived ? 'Restore conversation' : 'Archive conversation', event.currentTarget); }}>{conversation.archived ? 'Restore conversation' : 'Archive conversation'}</Button></>}
      {staff && <div className="zero-messaging-start-section"><Button size="sm" variant="outline" disabled={busy || conversation.archived || conversation.owner === 'human' && conversation.ownerId === controller.userId} onClick={event => { void takeover(event.currentTarget); }}>Take ownership</Button>
        {conversation.owner === 'human' && conversation.ownerId === controller.userId && <Button size="sm" variant="ghost" disabled={busy} onClick={event => { void destructive('archive', undefined, conversation.archived ? 'Reopen support request' : 'Resolve support request', event.currentTarget); }}>{conversation.archived ? 'Reopen support request' : 'Resolve support request'}</Button>}
        <Button size="sm" variant="ghost" disabled={busy || conversation.archived || conversation.owner !== 'human' || conversation.ownerId !== controller.userId} onClick={() => { void controller.manage('hand-back', 'triage'); }}>Return to triage</Button>
        {conversation.assistantId && <Button size="sm" variant="ghost" disabled={busy || conversation.archived || conversation.owner !== 'human' || conversation.ownerId !== controller.userId} onClick={() => { void controller.manage('hand-back', 'assistant'); }}>Return to assistant</Button>}</div>}
      <h4>Participants</h4><ScrollArea className="zero-messaging-start-scroll" style={{ height: Math.min(240, conversation.participants.length * 56) }}><div>{conversation.participants.map(member => {
        const profile = state.people[member.id] ?? member;
        const name = profile.name ?? (member.kind === 'assistant' ? 'Assistant' : 'Member');
        return <div key={member.id} className="zero-messaging-member-row" data-participant-id={member.id}>
          <MessagingAvatar participant={{ id: member.id, kind: member.kind, label: name, avatarShape: shape,
            avatar: <MessagingPrivateAvatar userId={member.id} label={name} privateAvatar={profile.privateAvatar} avatarUrl={profile.avatarUrl} /> }} />
          <span>{name}<small>{member.role}</small></span>
          {member.kind === 'user' && member.id !== controller.userId && (conversation.kind === 'group' || conversation.kind === 'direct')
            && mute('mutedPeople', member.id, 'Mute ' + name + ' across chats')}
          {owner && !configured && conversation.kind === 'group' && member.role === 'member' && member.kind === 'user' && <div><Button size="xs" variant="ghost" disabled={busy} onClick={event => { void destructive('transfer', member.id, 'Transfer ownership', event.currentTarget); }}>Make owner</Button>
            {conversation.kind === 'group' && <Button size="xs" variant="ghost" disabled={busy} onClick={event => { void destructive('remove', member.id, 'Remove participant', event.currentTarget); }}>Remove</Button>}</div>}
        </div>;
      })}</div></ScrollArea>
      {canAdd && <><Input aria-label="Find participant to add" value={query} placeholder="Find a person to add…" onChange={event => setQuery(event.target.value)} disabled={busy} />
        <div className="zero-messaging-add-list">{people.filter(person => !conversation.participants.some(row => row.id === person.id)).map(person => <Button size="sm" variant="ghost" key={person.id} disabled={busy}
          onClick={() => { void controller.manage('add', person.id); }}><MessagingAvatar participant={{ id: person.id, kind: 'user', label: person.name, avatarShape: shape,
            avatar: <MessagingPrivateAvatar userId={person.id} label={person.name} privateAvatar={person.privateAvatar} avatarUrl={person.avatarUrl} /> }} />Add {person.name}</Button>)}</div></>}
      {!configured && conversation.kind === 'group' && own && own.role !== 'owner' && own.role !== 'staff' && <Button size="sm" variant="ghost" disabled={busy} onClick={event => { void destructive('remove', controller.userId, 'Leave conversation', event.currentTarget); }}>Leave conversation</Button>}
      {owner && !configured && conversation.kind === 'group' && <p className="zero-messaging-workspace-hint">Transfer ownership to another member before leaving.</p>}
      {state.command?.error && <p role="alert" className="zero-messaging-workspace-notice">{state.command.error}</p>}
      {state.command?.phase === 'unknown' && <div className="zero-messaging-workspace-tools"><Button size="xs" onClick={() => { void controller.checkCommand(); }}>Check change</Button><Button size="xs" variant="outline" onClick={() => { void controller.retryCommand(); }}>Retry same change</Button></div>}
      </>}
      </PopoverViewport>}
    </PopoverContent></Popover>;
}
