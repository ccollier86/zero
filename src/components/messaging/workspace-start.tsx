'use client';
/** Share one bounded Zero directory and conversation command between the inbox and direct chats. */
import { useEffect, useState } from 'react';
import { Check } from '../animate-ui/icons/check';
import { Plus } from '../animate-ui/icons/plus';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Popover, PopoverContent, PopoverTrigger, PopoverViewport } from '../popover';
import { ScrollArea } from '../ui/scroll-area';
import { MenuActiveHighlight } from '../overlays/menu-active-highlight';
import type { MessagingAssistant, MessagingContact, MessagingDirectoryEntry } from '../../messaging/contracts';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import { MessagingAvatar } from './messaging-avatar';
import { MessagingTooltip } from './messaging-tooltip';
import { MessagingPrivateAvatar } from './messaging-private-avatar';
import type { AvatarGroupShape } from '../avatar-group/avatar-group-types';
import { useChatPopover } from './use-chat-popover';
import { WorkspacePortalStart } from './workspace-portal-start';
import { WorkspaceSupportStart } from './workspace-support-start';

interface StartProps {
  controller: MessagingWorkspaceController;
  state: MessagingWorkspaceState;
  shape?: AvatarGroupShape;
}

/** Keep portal support separate from the user directory. */
export function WorkspaceStart(props: StartProps & { onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const placement = useChatPopover();
  useEffect(() => {
    if (!open) return;
    props.onOpenChange?.(true);
    return () => props.onOpenChange?.(false);
  }, [open, props.onOpenChange]);
  if (props.state.capabilities?.portal) return <WorkspacePortalStart controller={props.controller} state={props.state} />;
  return <Popover open={open} onOpenChange={setOpen}>
    <MessagingTooltip label="New conversation" disabled={open}>
      <PopoverTrigger asChild><Button type="button" size="icon-sm" variant="outline" aria-label="New conversation">
        <Plus aria-hidden="true" />
      </Button></PopoverTrigger>
    </MessagingTooltip>
    <PopoverContent {...placement} align="end" className="zero-messaging-start" aria-label="Start a conversation">
      <h3>New conversation</h3>
      <PopoverViewport className="zero-messaging-start-body" style={{ maxHeight: 'min(36rem, calc(var(--radix-popover-content-available-height, 100dvh) - 4rem))' }}>
        <WorkspacePeerStart {...props} onStarted={() => setOpen(false)} />
      </PopoverViewport>
    </PopoverContent>
  </Popover>;
}

/** A direct conversation supplies a fixed second participant. Never expand or copy the source thread. */
export function WorkspacePeerStart({ controller, state, shape, direct, onStarted }: StartProps & {
  direct?: { id: string; peerId: string; name: string };
  onStarted: () => void;
}) {
  const [query, setQuery] = useState(''), [title, setTitle] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const maximum = (state.capabilities?.maxParticipants ?? 100) - (direct ? 2 : 1);
  const [people, setPeople] = useState<readonly MessagingDirectoryEntry[]>([]), [bots, setBots] = useState<readonly MessagingAssistant[]>([]), [contacts, setContacts] = useState<readonly MessagingContact[]>([]);
  const [cursor, setCursor] = useState<string | null>(null), [contactCursor, setContactCursor] = useState<string | null>(null), [after, setAfter] = useState<string | undefined>(), [contactAfter, setContactAfter] = useState<string | undefined>();
  const [contactLoading, setContactLoading] = useState(false), [botError, setBotError] = useState(false);
  const [container, setContainer] = useState<HTMLDivElement | null>(null), [error, setError] = useState<string | null>(null), [loading, setLoading] = useState(false);
  const locked = !!state.command && state.command.phase !== 'rejected';
  const showAssistants = !direct && state.capabilities?.assistant === true;
  useEffect(() => {
    const abort = new AbortController(); let stop: (() => void) | undefined;
    setLoading(true); setError(null); setPeople([]);
    const receive = (page: { items: readonly MessagingDirectoryEntry[]; nextCursor: string | null }) => {
      if (abort.signal.aborted || !controller.current()) return; setPeople(page.items); setCursor(page.nextCursor); setLoading(false);
    };
    const failed = () => { if (!abort.signal.aborted && controller.current()) { setPeople([]); setLoading(false); setError('The current directory could not be loaded.'); } };
    const timer = setTimeout(() => {
      if (abort.signal.aborted || !controller.current()) return;
      try {
        if (controller.source.watchDirectory) stop = controller.source.watchDirectory(receive, { signal: abort.signal, query: { search: query, after, limit: 50 }, onError: failed });
        else void controller.source.directory({ search: query, after, limit: 50 }, { signal: abort.signal }).then(receive).catch(failed);
      } catch { failed(); }
    }, 180);
    return () => { clearTimeout(timer); abort.abort(); stop?.(); };
  }, [controller, query, after]);
  useEffect(() => {
    if (!showAssistants) { setBots([]); setBotError(false); return; }
    const abort = new AbortController();
    setBotError(false);
    void controller.source.assistants.list({ signal: abort.signal }).then(page => { if (!abort.signal.aborted && controller.current()) setBots(page.items); }).catch(() => { if (!abort.signal.aborted && controller.current()) { setBots([]); setBotError(true); } });
    return () => abort.abort();
  }, [controller, showAssistants]);
  useEffect(() => {
    if (direct && state.capabilities?.directory !== 'contacts') return;
    const abort = new AbortController(); setContactLoading(true);
    const stop = controller.source.watchContacts(page => { if (!abort.signal.aborted && controller.current()) { setContacts(page.items); setContactCursor(page.nextCursor); } },
      { signal: abort.signal, query: { after: contactAfter, limit: 50 }, onConnection: value => { if (!abort.signal.aborted && controller.current()) setContactLoading(value !== 'connected'); },
        onError: () => { if (!abort.signal.aborted && controller.current()) { setContactLoading(false); setError('Contact updates are unavailable; recheck access before starting a conversation.'); } } });
    return () => { abort.abort(); stop(); };
  }, [controller, contactAfter, direct?.id, state.capabilities?.directory]);
  const candidates = people.filter(person => person.id !== controller.userId && person.id !== direct?.peerId);
  /** Bind the fixed participants again at activation. Only send selected IDs and the optional new title. */
  async function start() {
    if (locked || !controller.current() || !selected.length || selected.length > maximum) return;
    if (direct) {
      const { conversation, selectedId, capabilities } = controller.getSnapshot();
      if (selectedId !== direct.id || conversation?.id !== direct.id || conversation.kind !== 'direct' || conversation.archived
        || capabilities?.reuseMatchingGroup !== true || capabilities.portal || capabilities.directOnly
        || selected.length + 2 > capabilities.maxParticipants || !conversation.participants.some(row => row.id === direct.peerId)) return;
      await controller.create({ kind: 'group', title, userIds: [direct.peerId, ...selected], reuseMatchingGroup: true });
    } else {
      await controller.create({ kind: selected.length > 1 ? 'group' : 'direct', title, userIds: [...selected],
        ...(selected.length === 1 && state.capabilities?.reuseMatchingDirect ? { reuseMatchingDirect: true } : {}) });
    }
    if (controller.current() && controller.getSnapshot().command === null) onStarted();
  }
  const accepted = (id: string) => contacts.some(row => row.userId === id && row.state === 'accepted');
  return <>
      {direct && <div className="zero-messaging-group-intro">
        <strong>You and {direct.name}</strong>
        <p>Choose who else to include. Your private messages stay here. A group with exactly these people will reopen if one exists.</p>
      </div>}
      <Input autoFocus={!!direct} aria-label="Find people" placeholder="Find people…" value={query} disabled={locked} onChange={event => { setQuery(event.target.value); setAfter(undefined); }} />
      <ScrollArea className="zero-messaging-start-scroll" style={{ height: Math.min(240, Math.max(1, candidates.length) * 44) }}><div ref={setContainer} className="zero-messaging-start-choices">
        <MenuActiveHighlight container={container} activeSelector="[aria-pressed=true]" hoverSelector="[data-start-person]" preserveSelectionFill />
        {candidates.map(person => <div key={person.id} className="zero-messaging-start-person"><button data-start-person type="button" disabled={locked || (!state.capabilities?.directOnly && selected.length >= maximum && !selected.includes(person.id))} aria-pressed={selected.includes(person.id)}
          onClick={() => setSelected(value => {
            if (value.includes(person.id)) return value.filter(id => id !== person.id);
            if (state.capabilities?.directOnly) return [person.id];
            return value.length < maximum ? [...value, person.id] : value;
          })}>
          <MessagingAvatar participant={{ id: person.id, label: person.name, kind: 'user', avatarShape: shape,
            avatar: <MessagingPrivateAvatar userId={person.id} label={person.name} privateAvatar={person.privateAvatar} avatarUrl={person.avatarUrl} /> }} /><span>{person.name}</span>{selected.includes(person.id) && <Check aria-hidden="true" className="ms-auto size-4" />}</button>
          {state.capabilities?.directory === 'contacts' && !accepted(person.id) && <Button size="xs" variant="ghost" disabled={locked || contacts.some(row => row.userId === person.id && row.state === 'pending')}
            onClick={() => { void controller.requestContact(person.id); }}>{contacts.some(row => row.userId === person.id && row.state === 'pending') ? 'Pending' : 'Request contact'}</Button>}
        </div>)}
        {!loading && !candidates.length && <p className="zero-messaging-workspace-hint">No matching people.</p>}
      </div></ScrollArea>
      {(after || cursor) && <div className="zero-messaging-workspace-tools"><Button size="xs" variant="ghost" disabled={!after || loading} onClick={() => setAfter(undefined)}>First page</Button>
        <Button size="xs" variant="ghost" disabled={!cursor || loading} onClick={() => setAfter(cursor!)}>More people</Button></div>}
      {(direct || selected.length > 1) && <Input aria-label="Group name" placeholder={direct ? "Name for a new group (optional)" : "Group name (optional)"} value={title} maxLength={200} disabled={locked} onChange={event => setTitle(event.target.value)} />}
      <Button size="sm" disabled={!selected.length || locked} onClick={() => { void start(); }}>
        {direct ? 'Open group' : selected.length > 1 ? `Start group (${selected.length})` : 'Start conversation'}</Button>
      {state.capabilities?.directory === 'contacts' && <p className="zero-messaging-workspace-hint">Contact requests must be accepted. The server checks current contact and block policy when starting a conversation.</p>}
      {showAssistants && bots.length > 0 && <div className="zero-messaging-start-section"><h4>Assistants</h4>{bots.map(bot => <Button key={bot.id} size="sm" variant="ghost" disabled={locked} onClick={() => {
        void controller.openAssistant(bot.id).then(() => { if (controller.current() && !controller.getSnapshot().command) onStarted(); });
      }}>{bot.name}</Button>)}</div>}
      {!direct && state.capabilities?.support && <div className="zero-messaging-start-section"><h4>Support</h4>
        <WorkspaceSupportStart controller={controller} state={state} onStarted={onStarted} />
      </div>}
      {!direct && <IncomingContacts controller={controller} contacts={contacts} locked={locked} />}
      {(contactAfter || contactCursor) && <div className="zero-messaging-workspace-tools"><Button size="xs" variant="ghost" disabled={!contactAfter || contactLoading} onClick={() => setContactAfter(undefined)}>First contact page</Button>
        <Button size="xs" variant="ghost" disabled={!contactCursor || contactLoading} onClick={() => setContactAfter(contactCursor!)}>More contacts</Button></div>}
      {showAssistants && botError && <p role="status" className="zero-messaging-workspace-hint">Assistants could not be loaded. Close and reopen to retry.</p>}
      {loading && <p role="status" className="zero-messaging-workspace-hint">Loading directory…</p>}
      {(error || state.command?.error) && <p role="alert" className="zero-messaging-workspace-notice">{error ?? state.command?.error}</p>}
      {state.command?.phase === 'unknown' && <div className="zero-messaging-workspace-tools"><Button size="xs" onClick={() => { void controller.checkCommand(); }}>Check change</Button><Button size="xs" variant="outline" onClick={() => { void controller.retryCommand(); }}>Retry same change</Button></div>}
  </>;
}

/** Respond through the same guarded command in the inbox and the full contacts flow. */
export function IncomingContacts({ contacts, controller, locked }: {
  contacts: readonly MessagingContact[]; controller: MessagingWorkspaceController; locked: boolean;
}) {
  return <>{contacts.filter(row => row.state === 'pending' && row.direction === 'incoming').map(row => <div key={row.id} className="zero-messaging-start-section"><span>{row.name ?? 'Contact request'}</span><div>
        <Button size="xs" variant="outline" disabled={locked} onClick={() => { void controller.respondContact(row.userId, row.revision, true); }}>Accept {row.name ?? 'contact'}</Button>
        <Button size="xs" variant="ghost" disabled={locked} onClick={() => { void controller.respondContact(row.userId, row.revision, false); }}>Decline {row.name ?? 'contact'}</Button></div></div>)}</>;
}
