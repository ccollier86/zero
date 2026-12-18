'use client';
/** Offer only admitted identities. Opening a person is an explicit, receipt-backed direct-chat command. */
import { useEffect, useState } from 'react';
import type { AvatarGroupShape } from '../avatar-group/avatar-group-types';
import { IncomingContacts } from './workspace-start';
import type { MessagingDirectoryEntry, MessagingContact } from '../../messaging/contracts';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import { useMessagingPresence } from './use-messaging-presence';
import { MenuActiveHighlight } from '../overlays/menu-active-highlight';
import { MessagingAvatar } from './messaging-avatar';
import { MessagingPrivateAvatar } from './messaging-private-avatar';
import { MessageCircle } from '../animate-ui/icons/message-circle';

interface Props {
  controller: MessagingWorkspaceController;
  state: MessagingWorkspaceState;
  shape?: AvatarGroupShape;
  query: string;
  requests?: boolean;
}

export function WorkspacePeople({ controller, state, shape, query, requests }: Props) {
  const { presenceFor } = useMessagingPresence();
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [result, setResult] = useState<{ people: readonly MessagingDirectoryEntry[]; more: boolean; pending?: readonly MessagingContact[] } | 'unavailable'>();
  const contacts = state.capabilities?.directory === 'contacts';
  useEffect(() => {
    const abort = new AbortController();
    const signal = abort.signal;
    let stop: (() => void) | undefined;
    const current = () => !signal.aborted && controller.current();
    const onError = () => { if (current()) setResult('unavailable'); };
    const receive = (people: readonly MessagingDirectoryEntry[], more: boolean, pending?: readonly MessagingContact[]) => {
      if (current()) setResult({ people, more, pending });
    };
    const timer = setTimeout(() => {
      if (!current()) return;
      try {
        if (contacts) {
          stop = controller.source.watchContacts(page => receive(page.items.flatMap(contact =>
            contact.state === 'accepted' && contact.name && contact.name.toLowerCase().includes(query)
              ? [{ id: contact.userId, name: contact.name, privateAvatar: contact.privateAvatar, avatarUrl: contact.avatarUrl ?? null }] : []),
            page.hasMore, page.items.filter(row => row.state === 'pending' && row.direction === 'incoming')), { signal, query: { limit: 50 }, onError });
        } else if (controller.source.watchDirectory) {
          stop = controller.source.watchDirectory(page => receive(page.items, page.hasMore),
            { signal, query: { search: query, limit: 50 }, onError });
        }
      } catch { onError(); }
    }, query ? 180 : 0);
    return () => { clearTimeout(timer); abort.abort(); stop?.(); };
  }, [controller, query, contacts]);

  const recent = new Set(state.conversations.flatMap(row => row.kind === 'direct' ? row.participants.map(p => p.id) : []));
  const people = result && result !== 'unavailable' ? result.people.filter(p => p.id !== controller.userId && !recent.has(p.id)) : [];
  const locked = !!state.command && state.command.phase !== 'rejected';
  const empty = !state.conversations.length || query;
  const pending = requests && !query && result && result !== 'unavailable' ? result.pending : undefined;
  if (!result || result === 'unavailable' || !people.length && !empty && !result.more && !pending?.length) return null;
  return <section aria-label="People" className="zero-inbox-people">
    {!!pending?.length && <>
      <h3 className="zero-inbox-label">Contact requests</h3>
      <IncomingContacts controller={controller} contacts={pending} locked={locked} />
    </>}
    {people.length > 0 && <h3 className="zero-inbox-label">People</h3>}
    <div ref={setContainer} className="zero-inbox-directory">
      <MenuActiveHighlight container={container} hoverSelector="[data-inbox-person]" activeSelector="[data-active]" preserveSelectionFill={false} />
      {people.map(person => {
        const participant = { id: person.id, kind: 'user' as const, avatarShape: shape, label: person.name,
          avatar: <MessagingPrivateAvatar userId={person.id} label={person.name} privateAvatar={person.privateAvatar} avatarUrl={person.avatarUrl} /> };
        const presence = presenceFor(participant);
        return <button type="button" key={person.id} data-inbox-person="" className="zero-messaging-conversation"
          aria-label={'Message ' + person.name} disabled={locked} onClick={() => {
            if (!controller.current() || locked) return;
            void controller.create({ kind: 'direct', userIds: [person.id], reuseMatchingDirect: true });
          }}>
          <MessagingAvatar participant={participant} presence={presence} presenceEnabled />
          <span className="zero-inbox-person-name" dir="auto">{person.name}</span>
          {presence && <small>{presence.label}</small>}<MessageCircle aria-hidden="true" />
        </button>;
      })}
    </div>
    {result.more ? <p className="zero-inbox-hint">{contacts ? 'See more contacts in New conversation.' : 'Search by name to find more people.'}</p>
      : !people.length && empty && <p role="status" className="zero-inbox-hint">{query ? 'No other people found' : 'No conversations yet'}</p>}
  </section>;
}
