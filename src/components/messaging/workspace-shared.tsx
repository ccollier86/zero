'use client';
/** Private media, files and text references from a single conversation. */
import { useUserTimeZone } from '../../frontend/client/user-time-zone';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from '../animate-ui/icons/arrow-left';
import { ChevronLeft } from '../animate-ui/icons/chevron-left';
import { ChevronRight } from '../animate-ui/icons/chevron-right';
import { Download } from '../animate-ui/icons/download';
import { ExternalLink } from '../animate-ui/icons/external-link';
import { Link2 } from '../animate-ui/icons/link-2';
import { Paperclip } from '../animate-ui/icons/paperclip';
import { formatStorageBytes } from '../storage/storage-format';
import { Button } from '../ui/button';
import { ScrollArea } from '../ui/scroll-area';
import { MessagingTooltip } from './messaging-tooltip';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import { VoicePlayer } from './voice-player';
import { WorkspaceMedia, workspaceMediaKind } from './workspace-media';
import { sharedScope, watchSharedPage, type SharedFile, type SharedPage, type SharedRequest } from './workspace-shared-page';
import './workspace-shared.css';

const sections = { Media: 'attachments', Files: 'attachments', Links: 'links', Emails: 'emails' } as const;
type Section = keyof typeof sections;
const mediaTypes = ['All', 'Images', 'Videos'] as const;
type MediaType = typeof mediaTypes[number];
const WINDOW = 24;
type Props = { controller: MessagingWorkspaceController; state: MessagingWorkspaceState; onBack: () => void };

/** Remount the entire short-lived projection on a change of viewer, grant or selection. */
export function WorkspaceShared({ controller, state, onBack }: Props) {
  const scope = sharedScope(controller, state);
  return <div className="zero-messaging-shared">
    <div className="zero-messaging-shared-heading">
      <MessagingTooltip label="Back to conversation settings">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Back to conversation settings" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
        </Button>
      </MessagingTooltip>
      <h3>Shared items</h3>
    </div>
    {scope ? <SharedView key={scope} scope={scope} controller={controller} /> : <p role="status">Shared items unavailable.</p>}
  </div>;
}

/** Keep file metadata across local filters. Only a change of source or cursor needs a new watch. */
function SharedView({ controller, scope }: { controller: MessagingWorkspaceController; scope: string }) {
  const [section, setSection] = useState<Section>('Media');
  const [filter, setFilter] = useState<MediaType>('All');
  const [request, setRequest] = useState<SharedRequest>({ shared: 'attachments' });
  const [response, setResponse] = useState<{ request: SharedRequest; page: SharedPage | null | undefined }>();
  const page = response?.request === request ? response.page : undefined;
  useLayoutEffect(() => watchSharedPage(controller, scope, request, value => setResponse({ request, page: value })),
    [controller, scope, request]);
  function choose(next: Section) {
    if (section === next) return;
    setSection(next);
    setFilter('All');
    if (sections[next] !== request.shared || request.cursor) setRequest({ shared: sections[next] });
  }
  return <>
    <div className="zero-messaging-shared-sections" role="group" aria-label="Shared item type">
      {(Object.keys(sections) as Section[]).map(item => <Button type="button" size="sm" key={item} variant="ghost"
        autoFocus={item === 'Media'} aria-pressed={item === section} onClick={() => choose(item)}>{item}</Button>)}
    </div>
    {section === 'Media' && <div className="zero-messaging-shared-filters" role="group" aria-label="Media type">
      {mediaTypes.map(item => <Button type="button" size="sm" key={item} variant="ghost"
        aria-pressed={item === filter} onClick={() => setFilter(item)}>{item}</Button>)}
    </div>}
    {page === null ? <div role="alert"><p>Shared items are unavailable.</p>
      <Button variant="ghost" type="button" onClick={() => setRequest({ shared: request.shared })}>Retry</Button>
    </div> : !page ? <p role="status">Loading shared items…</p>
      : <SharedResults key={section + filter} section={section} filter={filter} page={page} request={request}
          move={cursor => setRequest({ shared: request.shared, cursor })} />}
  </>;
}

/** A single message can contain many links. Limit rendered controls independently of the server range. */
function SharedResults({ section, filter, page, request, move }: {
  section: Section; filter: MediaType; page: SharedPage; request: SharedRequest; move: (cursor?: SharedRequest['cursor']) => void;
}) {
  const timeZone = useUserTimeZone();
  const date = useMemo(() => new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' }), [timeZone]);
  const gallery = section === 'Media';
  const files = page.files.filter(({ file }) => {
    const kind = workspaceMediaKind(file);
    return gallery ? kind && (filter === 'All' || kind === (filter === 'Images' ? 'image' : 'video')) : !kind;
  });
  const count = files.length + page.references.length;
  const last = Math.floor(Math.max(count - 1, 0) / WINDOW) * WINDOW;
  const [offset, setOffset] = useState(request.cursor && 'after' in request.cursor ? last : 0);
  const start = Math.min(offset, last);
  const older = start + WINDOW < count || !!page.older, newer = start > 0 || !!page.newer;
  const topic = gallery ? filter === 'All' ? 'photos or videos' : filter.toLowerCase() : section.toLowerCase();
  return <>
    {count ? <ScrollArea key={start} className="zero-messaging-shared-scroll">
      <ul aria-label={section} className="zero-messaging-shared-items" data-gallery={gallery || undefined}>
        {files.slice(start, start + WINDOW).map(item => <SharedAttachment key={item.file.id} item={item} date={date} />)}
        {page.references.slice(start, start + WINDOW).map(item => <li key={item.messageId + '/' + item.href}>
          <a href={item.href} rel="noopener noreferrer nofollow" referrerPolicy="no-referrer"
            target={section === 'Links' ? '_blank' : undefined} className="zero-messaging-shared-row"
            onClick={event => { if (!page.current()) event.preventDefault(); }}
            onAuxClick={event => { if (!page.current()) event.preventDefault(); }}>
            {section === 'Links' ? <Link2 aria-hidden="true" /> : <span aria-hidden="true">@</span>}
            <span><b dir="ltr">{item.label}</b><time>{date.format(item.createdAt)}</time></span>
            <ExternalLink aria-hidden="true" />
          </a>
        </li>)}
      </ul>
    </ScrollArea> : <p role="status">No {topic}{older || newer || request.cursor ? ' in this range' : ' shared yet'}.</p>}
    {older || newer ? <div className="zero-messaging-shared-nav">
      <Button type="button" size="sm" variant="ghost" disabled={!newer}
        onClick={() => start ? setOffset(start - WINDOW) : move(page.newer)}><ChevronLeft aria-hidden="true" />Newer</Button>
      <Button type="button" size="sm" variant="ghost" disabled={!older}
        onClick={() => start + WINDOW < count ? setOffset(start + WINDOW) : move(page.older)}>Older<ChevronRight aria-hidden="true" /></Button>
    </div> : request.cursor && <Button type="button" variant="ghost" onClick={() => move()}>Return to latest</Button>}
  </>;
}

/** The preview components own their private URLs. A separate download starts only on user activation. */
function SharedAttachment({ item, date }: { item: SharedFile; date: Intl.DateTimeFormat }) {
  const { file, read, createdAt } = item, kind = workspaceMediaKind(file);
  const active = useRef<AbortController | null>(null);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => () => active.current?.abort(), [item]);
  async function download() {
    if (active.current && !active.current.signal.aborted) return;
    setFailed(false);
    const stop = new AbortController();
    active.current = stop;
    try {
      const bytes = await read(stop.signal);
      stop.signal.throwIfAborted();
      const url = URL.createObjectURL(bytes), link = document.createElement('a');
      try {
        link.href = url;
        link.download = file.name;
        link.rel = 'noopener';
        link.click();
      } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch { if (!stop.signal.aborted) setFailed(true); }
    finally { if (active.current === stop) active.current = null; }
  }
  return <li>
    {kind ? <WorkspaceMedia file={file} kind={kind} source={read} onDownload={download} />
      : file.mimeType?.startsWith('audio/') ? <VoicePlayer name={file.name} source={read} onDownload={download} />
      : <Button type="button" variant="ghost" className="zero-messaging-shared-row" aria-label={'Download, ' + file.name} onClick={download}>
        <Paperclip aria-hidden="true" /><b dir="auto">{file.name}</b><Download aria-hidden="true" />
      </Button>}
    <small>{formatStorageBytes(file.sizeBytes)} · <time>{date.format(createdAt)}</time></small>
    {failed && <small role="status">Download unavailable. Try again.</small>}
  </li>;
}
