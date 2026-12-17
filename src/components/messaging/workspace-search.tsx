'use client';
/** Conversation search owns a short-lived projection, independent of the live transcript and read cursor. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DurableMessage, MessageHistoryQuery } from '../../messaging/contracts';
import { ArrowLeft } from '../animate-ui/icons/arrow-left';
import { ChevronLeft } from '../animate-ui/icons/chevron-left';
import { ChevronRight } from '../animate-ui/icons/chevron-right';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { ScrollArea } from '../ui/scroll-area';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import './workspace-search.css';

type Props = { controller: MessagingWorkspaceController; state: MessagingWorkspaceState };
type Cursor = { from: number; before: number } | { from: number; after: number };
type Matches = { rows: readonly DurableMessage[]; from: number; older?: Cursor; newer?: Cursor };
type Request = { term: string; cursor?: Cursor; selected?: { matches: Matches; index: number } | 'nearest' };
type Result = { matches: Matches; detail?: { index: number; rows: readonly DurableMessage[] } };
const PAGE_SIZE = 12, NEIGHBORS = 4;

/** A role change or a new admission invalidates even a search for the same conversation ID. */
function searchScope({ state, controller }: Props) {
  const conversation = state.conversation;
  if (!controller.current() || state.status !== 'ready' || state.loading || !conversation || conversation.id !== state.selectedId) return;
  const member = conversation.participants.find(row => row.id === controller.userId && row.kind === 'user');
  if (!member) return;
  return JSON.stringify([conversation.id, conversation.revision, controller.userId, member.role, member.joinedAt]);
}

/** Read one result page or the two contiguous ranges around a hit. Never walk intervening history. */
export async function readWorkspaceSearch(props: Props, request: Request, signal: AbortSignal): Promise<Result> {
  const { controller, state } = props, scope = searchScope(props), conversation = state.conversation;
  if (!scope || !conversation) throw new Error('Search unavailable.');
  const staff = conversation.kind === 'support' && conversation.participants.some(row => row.id === controller.userId && row.role === 'staff');
  const current = () => {
    signal.throwIfAborted();
    if (scope !== searchScope({ controller, state: controller.getSnapshot() })) throw new Error('Search access changed.');
  };
  const page = async (query: MessageHistoryQuery & { limit: number }, from?: number) => {
    current();
    const result = await controller.source.messages.list(conversation.id, query, { signal });
    current();
    const { history, items } = result;
    if (!history || history.revision !== conversation.revision || history.visibility !== (staff ? 'staff' : 'conversation')
      || !Number.isSafeInteger(history.from) || history.from < 1 || from !== undefined && history.from !== from
      || items.length > query.limit || items.some(row => row.conversationId !== conversation.id || row.sequence < history.from
        || !staff && row.visibility !== 'conversation' || query.before !== undefined && row.sequence >= query.before
        || query.after !== undefined && row.sequence <= query.after || query.search !== undefined && row.deleted)) {
      throw new Error('Search history changed.');
    }
    return { ...result, from: history.from };
  };
  const { term, cursor, selected } = request;
  let matches: Matches;
  if (selected && selected !== 'nearest') matches = selected.matches;
  else {
    const forward = cursor && 'after' in cursor;
    const boundary = forward ? { after: cursor.after } : cursor ? { before: cursor.before } : {};
    const result = await page({ search: term.trim(), limit: PAGE_SIZE, ...boundary }, cursor?.from);
    const rows = forward ? [...result.items].reverse() : result.items;
    const from = result.from;
    matches = { rows, from,
      older: rows.length && (forward || result.hasMore) ? { from, before: rows.at(-1)!.sequence } : undefined,
      newer: rows.length && (forward ? result.hasMore : cursor) ? { from, after: rows[0]!.sequence } : undefined };
  }
  if (!selected || !matches.rows.length) { current(); return { matches }; }
  const index = selected === 'nearest' ? cursor && 'after' in cursor ? matches.rows.length - 1 : 0 : selected.index;
  const hit = matches.rows[index]!;
  const [earlier, later] = await Promise.all([
    page({ before: hit.sequence, limit: NEIGHBORS }, matches.from),
    page({ after: hit.sequence - 1, limit: NEIGHBORS + 1 }, matches.from),
  ]);
  current();
  const anchor = later.items[0];
  if (!anchor || anchor.deleted || anchor.id !== hit.id || anchor.sequence !== hit.sequence || anchor.revision !== hit.revision) {
    throw new Error('The matching message changed.');
  }
  return { matches, detail: { index, rows: [...earlier.items].reverse().concat(later.items) } };
}

/** Revoke the entire local result set on a changed scope, including late requests and selected context. */
export function WorkspaceSearch(props: Props) {
  const scope = searchScope(props);
  return scope ? <SearchView key={scope} {...props} /> : <p role="status">Search unavailable.</p>;
}

/** Keep at most one page of hits. Cursor direction supplies the reverse link without a growing stack. */
function SearchView({ state, controller }: Props) {
  const [request, setRequest] = useState<Request>({ term: '' });
  const [response, setResponse] = useState<{ request: Request; result: Result | null }>();
  const viewport = useRef<HTMLDivElement>(null);
  const date = useMemo(() => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }), []);
  const result = response?.request === request ? response.result : undefined;
  const { term, cursor } = request;
  const searching = !!term.trim();
  const scope = searchScope({ state, controller });
  useEffect(() => {
    setResponse(undefined);
    if (!searching) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      const props = { state: controller.getSnapshot(), controller };
      if (!scope || searchScope(props) !== scope) return;
      void readWorkspaceSearch(props, request, abort.signal).then(
        result => { if (!abort.signal.aborted) setResponse({ request, result }); },
        () => { if (!abort.signal.aborted) { setResponse({ request, result: null }); abort.abort(); } },
      );
    }, request.selected || cursor ? 0 : 220);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [request, controller, searching, cursor, scope]);
  useLayoutEffect(() => {
    const view = viewport.current, hit = view?.querySelector<HTMLElement>('[data-search-anchor]');
    if (!view || !hit) return;
    view.scrollTop += hit.getBoundingClientRect().top - view.getBoundingClientRect().top - Math.max(0, (view.clientHeight - hit.offsetHeight) / 2);
    hit.focus({ preventScroll: true });
  }, [result]);
  const matches = result?.matches, detail = result?.detail;
  const anchor = detail && matches?.rows[detail.index];
  function move(older: boolean) {
    if (!matches) return;
    const index = detail && detail.index + (older ? 1 : -1);
    if (index !== undefined && matches.rows[index]) setRequest({ term, cursor, selected: { matches, index } });
    else setRequest({ term, cursor: older ? matches.older : matches.newer, selected: detail ? 'nearest' : undefined });
  }
  return <div className="zero-messaging-search">
    {detail || request.selected && result === undefined ? <Button type="button" variant="ghost" onClick={() => setRequest({ term, cursor })}>
      <ArrowLeft aria-hidden="true" />Back to results
    </Button> : <Input autoFocus aria-label="Search messages" placeholder="Search this conversation…" maxLength={200}
      autoComplete="off" value={term} onChange={event => setRequest({ term: event.target.value })} />}
    {!searching ? <p>Search by the start of one or more words.</p>
      : result === null ? <div role="alert">Messages may have changed. <Button type="button" variant="ghost" onClick={() => setRequest({ term })}>Retry search</Button></div>
      : !matches ? <p role="status">Searching…</p>
      : !matches.rows.length ? <div role="status"><p>No matching messages.</p>
        {cursor && <Button type="button" variant="ghost" onClick={() => setRequest({ term })}>Return to latest results</Button>}
      </div>
      : <>
        <ScrollArea viewportRef={viewport} className="zero-messaging-search-scroll">
          {(detail?.rows ?? matches.rows).map((row, index) => {
            const sender = row.authorId === controller.userId ? 'You' : state.people[row.authorId]?.name
              ?? (row.authorKind === 'assistant' ? 'Assistant' : row.authorKind === 'external' ? 'Visitor' : 'Member');
            const content = <>
              <span className="zero-messaging-search-meta"><b>{sender}</b><time>{date.format(row.createdAt)}</time></span>
              {row.visibility === 'staff' && <small>Private team note</small>}
              <span dir="auto">{row.deleted ? 'Message removed' : row.text || 'Attachment'}</span>
            </>;
            return detail ? <article key={row.id} tabIndex={-1} data-search-anchor={row.id === anchor?.id || undefined}>{content}</article>
              : <Button key={row.id} data-search-result="" type="button" variant="ghost"
                onClick={() => setRequest({ term, cursor, selected: { matches, index } })}>{content}</Button>;
          })}
        </ScrollArea>
        <div className="zero-messaging-search-nav">
          <Button type="button" variant="ghost" disabled={!matches.older && !(detail && detail.index < matches.rows.length - 1)}
            onClick={() => move(true)} aria-label={detail ? 'Previous match' : 'Older results'}>
            <ChevronLeft aria-hidden="true" />{detail ? 'Previous' : 'Older'}
          </Button>
          <Button type="button" variant="ghost" disabled={!matches.newer && !detail?.index}
            onClick={() => move(false)} aria-label={detail ? 'Next match' : 'Newer results'}>
            {detail ? 'Next' : 'Newer'}<ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </>}
  </div>;
}
