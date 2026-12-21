'use client';
/** Conversation search owns a short-lived projection, independent of the live transcript and read cursor. */
import { useUserTimeZone } from '../../frontend/client/user-time-zone';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DurableMessage, MessageHistoryQuery, MessagingPage } from '../../messaging/contracts';
import { MessagingLiveError } from '../../messaging/live-error';
import { ArrowLeft } from '../animate-ui/icons/arrow-left';
import { ChevronLeft } from '../animate-ui/icons/chevron-left';
import { ChevronRight } from '../animate-ui/icons/chevron-right';
import { Button } from '../ui/button';
import { MessagingTooltip } from './messaging-tooltip';
import { Input } from '../ui/input';
import { ScrollArea } from '../ui/scroll-area';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import { messagePreview } from './workspace-timeline';
import './workspace-search.css';

type Props = { controller: MessagingWorkspaceController; state: MessagingWorkspaceState };
type ViewProps = Props & { onBack: () => void };
type Cursor = { from: number; before: number } | { from: number; after: number };
type Matches = { rows: readonly DurableMessage[]; from: number; older?: Cursor; newer?: Cursor };
type Request = { term: string; cursor?: Cursor; selected?: { matches: Matches; index: number } | 'nearest'; restore?: string };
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

interface SearchPlan {
  query: MessageHistoryQuery & { limit: number };
  project(page: MessagingPage<DurableMessage>): Result;
}

/** Keep exactly one authorized live page open, including for matches outside the retained transcript. */
export async function planWorkspaceSearch(props: Props, request: Request, signal: AbortSignal): Promise<SearchPlan> {
  const { controller, state } = props, scope = searchScope(props), conversation = state.conversation;
  if (!scope || !conversation) throw new Error('Search unavailable.');
  const { id, revision } = conversation;
  const staff = conversation.kind === 'support' && conversation.participants.some(row => row.id === controller.userId && row.role === 'staff');
  /** Recheck admission for every update, even after cancellation or a repeated selection of the same ID. */
  function current() {
    signal.throwIfAborted();
    if (scope !== searchScope({ controller, state: controller.getSnapshot() })) throw new Error('Search access changed.');
  }
  current();
  /** A cursor or selected hit belongs to one history bound and visibility lane. */
  function admit({ history, items }: MessagingPage<DurableMessage>, query: SearchPlan['query'], from?: number) {
    current();
    if (!history || history.revision !== revision || history.visibility !== (staff ? 'staff' : 'conversation')
      || !Number.isSafeInteger(history.from) || history.from < 1 || from !== undefined && history.from !== from
      || items.length > query.limit || items.some(row => row.conversationId !== id || row.sequence < history.from
        || !staff && row.visibility !== 'conversation' || query.before !== undefined && row.sequence >= query.before
        || query.after !== undefined && row.sequence <= query.after || query.search !== undefined && row.deleted)) {
      throw new Error('Search history changed.');
    }
    return history.from;
  }
  const { term, cursor, selected } = request;
  const forward = cursor && 'after' in cursor;
  const boundary = forward ? { after: cursor.after } : cursor ? { before: cursor.before } : {};
  const query = { search: term.trim(), limit: PAGE_SIZE, ...boundary };
  /** Newest first for hits, regardless of cursor direction. */
  function hits(page: MessagingPage<DurableMessage>): Result {
    const from = admit(page, query, cursor?.from);
    const rows = forward ? [...page.items].reverse() : page.items;
    return { matches: { rows, from,
      older: rows.length && (forward || page.hasMore) ? { from, before: rows.at(-1)!.sequence } : undefined,
      newer: rows.length && (forward ? page.hasMore : cursor) ? { from, after: rows[0]!.sequence } : undefined } };
  }
  if (!selected) return { query, project: hits };
  // Only crossing the page boundary requires a separate lookup to identify the next hit.
  const matches = selected === 'nearest'
    ? hits(await controller.source.messages.list(conversation.id, query, { signal })).matches : selected.matches;
  if (!matches.rows.length) return { query, project: hits };
  const index = selected === 'nearest' ? forward ? matches.rows.length - 1 : 0 : selected.index;
  const hit = matches.rows[index]!;
  const preceding = Math.min(NEIGHBORS, hit.sequence - matches.from);
  const context = { after: hit.sequence - preceding - 1, limit: preceding + 1 + NEIGHBORS };
  return { query: context, project(page) {
    admit(page, context, matches.from);
    const anchor = page.items.find(row => row.sequence === hit.sequence);
    if (!anchor || anchor.deleted || anchor.id !== hit.id || anchor.revision !== hit.revision) {
      throw new Error('The matching message changed.');
    }
    return { matches, detail: { index, rows: page.items } };
  } };
}

/** Revoke the entire local result set on a changed scope, including late requests and selected context. */
export function WorkspaceSearch(props: ViewProps) {
  const scope = searchScope(props);
  return scope ? <SearchView key={scope} {...props} /> : <>
    <Button variant="ghost" onClick={props.onBack}><ArrowLeft aria-hidden="true" />Back to conversation settings</Button>
    <p role="status">Search unavailable.</p>
  </>;
}

/** Show why a long message matched without adding markup from user input or guessing at stemmed results. */
export function searchExcerpt(text: string, term: string, full: boolean) {
  const prefixes = (term.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).slice(0, 16);
  for (const match of text.matchAll(/[\p{L}\p{N}_]+/gu)) {
    const word = match[0].toLowerCase();
    if (!prefixes.some(prefix => word.startsWith(prefix))) continue;
    const start = match.index, end = start + match[0].length;
    const before = full || start <= 26 ? text.slice(0, start) : '…' + text.slice(start - 22, start).replace(/^[\uDC00-\uDFFF]/, '');
    return <>{before}<mark>{match[0]}</mark>{text.slice(end)}</>;
  }
  return text;
}

/** Keep at most one page of hits. Cursor direction supplies the reverse link without a growing stack. */
function SearchView({ state, controller, onBack }: ViewProps) {
  const [request, setRequest] = useState<Request>({ term: '' });
  const [response, setResponse] = useState<{ request: Request; result: Result | null }>();
  const viewport = useRef<HTMLDivElement>(null);
  const timeZone = useUserTimeZone();
  const date = useMemo(() => new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' }), [timeZone]);
  const result = response?.request === request ? response.result : undefined;
  const { term, cursor } = request;
  const searching = !!term.trim();
  const scope = searchScope({ state, controller });
  useEffect(() => {
    setResponse(undefined);
    if (!searching) return;
    const abort = new AbortController();
    let stop: (() => void) | undefined;
    /** Clear the entire surface on a withdrawn grant or a changed anchor. */
    function fail() {
      if (abort.signal.aborted) return;
      setResponse({ request, result: null });
      abort.abort();
    }
    const timer = setTimeout(() => {
      const props = { state: controller.getSnapshot(), controller };
      if (!scope || searchScope(props) !== scope) return;
      void planWorkspaceSearch(props, request, abort.signal).then(plan => {
        if (abort.signal.aborted || searchScope({ controller, state: controller.getSnapshot() }) !== scope) return;
        stop = controller.source.watchMessages(props.state.selectedId!, page => {
          if (abort.signal.aborted) return;
          try { setResponse({ request, result: plan.project(page) }); } catch { fail(); }
        }, { query: plan.query, signal: abort.signal, onError: error => {
          if (abort.signal.aborted) return;
          if (error instanceof MessagingLiveError && error.retryable) setResponse(undefined);
          else fail();
        } });
      }).catch(fail);
    }, request.selected || cursor ? 0 : 220);
    return () => { clearTimeout(timer); abort.abort(); stop?.(); };
  }, [request, controller, searching, cursor, scope]);
  const selectedId = result?.detail && result.matches.rows[result.detail.index]?.id;
  const restoreId = result && request.restore;
  useLayoutEffect(() => {
    const view = viewport.current;
    const hit = restoreId ? [...(view?.querySelectorAll<HTMLElement>('[data-search-result]') ?? [])]
      .find(row => row.dataset.searchResult === restoreId) : view?.querySelector<HTMLElement>('[data-search-anchor]');
    if (!view || !hit) return;
    view.scrollTop += hit.getBoundingClientRect().top - view.getBoundingClientRect().top - Math.max(0, (view.clientHeight - hit.offsetHeight) / 2);
    hit.focus({ preventScroll: true });
  }, [selectedId, restoreId]);
  const matches = result?.matches, detail = result?.detail;
  const anchor = detail && matches?.rows[detail.index];
  function move(older: boolean) {
    if (!matches) return;
    const index = detail && detail.index + (older ? 1 : -1);
    if (index !== undefined && matches.rows[index]) setRequest({ term, cursor, selected: { matches, index } });
    else setRequest({ term, cursor: older ? matches.older : matches.newer, selected: detail ? 'nearest' : undefined });
  }
  const inspecting = !!detail || !!request.selected && result === undefined;
  const backLabel = inspecting ? 'Back to results' : 'Back to conversation settings';
  return <div className="zero-messaging-search">
    <div className="zero-messaging-group-heading">
      <MessagingTooltip label={backLabel} disabled={inspecting}>
        <Button type="button" size={inspecting ? 'sm' : 'icon-sm'} variant="ghost" aria-label={backLabel}
          onClick={inspecting ? () => setRequest({ term, cursor, restore: anchor?.id }) : onBack}>
          <ArrowLeft aria-hidden="true" />
          {inspecting && backLabel}
        </Button>
      </MessagingTooltip>
      {!inspecting && <h3>Search messages</h3>}
    </div>
    {!inspecting && <Input autoFocus={!request.restore} aria-label="Search messages" placeholder="Search this conversation…" maxLength={200}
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
              <span dir="auto">{!detail || row.id === anchor?.id ? searchExcerpt(messagePreview(row), term, !!detail) : messagePreview(row)}</span>
            </>;
            return detail ? <article key={row.id} tabIndex={-1} data-search-anchor={row.id === anchor?.id || undefined}>{content}</article>
              : <Button key={row.id} data-search-result={row.id} type="button" variant="ghost"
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
