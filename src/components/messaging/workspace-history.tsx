'use client';
/** A past membership has its own read-only view, with no live conversation controller selection. */
import { useUserTimeZone } from '../../frontend/client/user-time-zone';
import { useEffect, useMemo, useState } from 'react';
import type { MessagingHistoryMessage, MessagingHistoryPeriod, MessagingPage } from '../../messaging/contracts';
import { ArrowLeft } from '../animate-ui/icons/arrow-left';
import { Clock } from '../animate-ui/icons/clock';
import { X } from '../animate-ui/icons/x';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { ScrollArea } from '../ui/scroll-area';
import { Popover, PopoverContent, PopoverTrigger } from '../popover';
import { HistoryAttachment } from './history-attachment';
import { MessagingTooltip } from './messaging-tooltip';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import { useChatPopover } from './use-chat-popover';
import './workspace-history.css';

interface Props {
  labeled?: boolean;
  controller: MessagingWorkspaceController;
  state: MessagingWorkspaceState;
  onOpenChange?: (open: boolean) => void;
}
type Selection = { after?: string; period?: MessagingHistoryPeriod; before?: number; search?: string };
type View = { selection: Selection; periods?: MessagingPage<MessagingHistoryPeriod>; messages?: MessagingPage<MessagingHistoryMessage> };
const PAGE_SIZE = 12;

/** Only offer history on a native surface that can withdraw the current page on access loss. */
export function WorkspaceHistory({ labeled, controller, state, onOpenChange }: Props) {
  const placement = useChatPopover();
  const [open, setOpen] = useState(false);
  const allowed = controller.current() && state.status === 'ready' && state.capabilities?.historyPeriods
    && !state.capabilities.portal && !state.capabilities.directOnly && !!controller.source.watchHistoryPeriods && !!controller.source.watchHistoryMessages;
  useEffect(() => {
    if (!allowed) { setOpen(false); return; }
    if (open) { onOpenChange?.(true); return () => onOpenChange?.(false); }
  }, [open, allowed, onOpenChange]);
  if (!allowed) return null;
  return <Popover open={open} onOpenChange={setOpen}>
    <MessagingTooltip label="Past groups" disabled={open}>
      <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label="Past groups">
        <Clock aria-hidden="true" />{labeled && 'Past groups'}
      </Button></PopoverTrigger>
    </MessagingTooltip>
    <PopoverContent {...placement} align="end" aria-label="Past groups" className="zero-messaging-history">
      {open && <HistoryView controller={controller} close={() => setOpen(false)} />}
    </PopoverContent>
  </Popover>;
}

/** Mount a single paged projection. An error clears the title, messages and any active downloads. */
function HistoryView({ controller, close }: { controller: MessagingWorkspaceController; close: () => void }) {
  const [selection, select] = useState<Selection | null>({});
  const [view, setView] = useState<View>();
  const timeZone = useUserTimeZone();
  const date = useMemo(() => new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' }), [timeZone]);
  useEffect(() => {
    setView(undefined);
    if (!selection) return;
    const abort = new AbortController(), signal = abort.signal;
    let stop: (() => void) | undefined;
    const fail = () => {
      if (signal.aborted) return;
      abort.abort(); select(null); setView(undefined);
    };
    const accept = (next: View) => {
      if (signal.aborted) return;
      if (!controller.current()) return fail();
      setView(next);
    };
    const { period, after, before } = selection;
    const search = selection.search?.trim();
    const timer = setTimeout(() => {
      if (signal.aborted || !controller.current()) return fail();
      const options = { signal, onError: fail, onConnection: (state: string) => { if (state === 'unavailable') fail(); } };
      try {
        if (!period) stop = controller.source.watchHistoryPeriods!(periods => accept({ selection, periods }),
          { ...options, query: { limit: PAGE_SIZE, after } });
        else stop = controller.source.watchHistoryMessages!(period.id, messages => {
          if (messages.items.some(row => row.sequence < period.from || row.sequence > period.through
            || before !== undefined && row.sequence >= before || row.visibility !== 'conversation')) return fail();
          accept({ selection, messages });
        }, { ...options, query: { before, limit: PAGE_SIZE, search: search || undefined } });
      } catch { fail(); }
    }, search && !before ? 220 : 0);
    return () => { clearTimeout(timer); abort.abort(); stop?.(); };
  }, [controller, selection]);
  const current = view && view.selection === selection ? view : undefined;
  const period = selection?.period, page = current?.messages ?? current?.periods;
  const first = period ? !!selection?.before : !!selection?.after;
  const back = () => select({ after: selection?.after });
  return <>
    <div className="zero-messaging-history-header">
      {period && <MessagingTooltip label="Back to past groups">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Back to past groups" onClick={back}><ArrowLeft aria-hidden="true" /></Button>
      </MessagingTooltip>}
      <h3>{period?.title || (period ? 'Group conversation' : 'Past groups')}</h3>
      <MessagingTooltip label="Close past groups">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close past groups" onClick={close}><X aria-hidden="true" /></Button>
      </MessagingTooltip>
    </div>
    {period ? <>
      <p>Read only · Left {date.format(period.leftAt)}</p>
      <Input aria-label="Search past messages" placeholder="Search past messages…" autoComplete="off" maxLength={200} value={selection?.search ?? ''}
        onChange={event => select({ ...selection, search: event.target.value, before: undefined })} />
    </> : <p>Read messages from each time you belonged to a group you left.</p>}
    {!selection ? <div role="alert">Past messages are unavailable. <Button variant="ghost" type="button" onClick={() => select({})}>Recheck access</Button></div>
      : !page ? <p role="status">Loading history…</p>
      : !page.items.length ? <p role="status">{period ? selection.search?.trim() ? 'No matching past messages.' : 'No messages in this period.'
        : first || page.hasMore ? 'No available groups on this page.' : 'No past groups.'}</p>
      : <ScrollArea className="zero-messaging-history-scroll">
        {current?.periods?.items.map(row => <Button type="button" variant="ghost" key={row.id} data-history-period=""
          onClick={() => select({ after: selection.after, period: row })}>
          <b dir="auto">{row.title || 'Group conversation'}</b>
          <time>Left {date.format(row.leftAt)}</time>
        </Button>)}
        {period && current?.messages?.items.map(message => <article key={message.id} data-history-message="">
          <header><b>{message.authorId === controller.userId ? 'You' : 'Member'}</b><time>{date.format(message.createdAt)}</time></header>
          {message.deleted ? <span>Message unavailable</span> : <>
            {message.text && <span dir="auto">{message.text}</span>}
            {message.attachmentIds.map(id => <HistoryAttachment key={id} id={id} periodId={period.id} message={message} controller={controller} />)}
          </>}
        </article>)}
      </ScrollArea>}
    {selection && page && (first || page.hasMore) && <div className="zero-messaging-history-nav">
      <Button type="button" size="sm" variant="ghost" disabled={!first}
        onClick={() => select(period ? { ...selection, before: undefined } : {})}>Most recent</Button>
      <Button type="button" size="sm" variant="ghost" disabled={!page.nextCursor}
        onClick={() => select(period ? { ...selection, before: Number(page.nextCursor) } : { after: page.nextCursor! })}>Older</Button>
    </div>}
  </>;
}
