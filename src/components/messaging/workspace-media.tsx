'use client';
/** Show an inline preview only after a participant asks to open an admitted private attachment. */
import { useLayoutEffect, useRef, useState } from 'react';
import type { NativeMessagingAttachmentDisplay } from '../../messaging/presentation';
import { detectMimeType } from '../../storage/mime';
import { Download } from '../animate-ui/icons/download';
import { Eye } from '../animate-ui/icons/eye';
import { Play } from '../animate-ui/icons/play';
import { X } from '../animate-ui/icons/x';
import { BlogMediaContext, useMediaController } from '../blog/blog-media-controller';
import {
  VideoPlayerContent, VideoPlayerControlBar, VideoPlayerFullscreenButton, VideoPlayerMuteButton,
  VideoPlayerPlayButton, VideoPlayerTimeDisplay, VideoPlayerTimeRange,
} from '../blog/blog-media-controls';
import { Button } from '../ui/button';
import { MessagingTooltip } from './messaging-tooltip';
import { Card, CardMedia } from '../ui/card';
import './workspace-media.css';

type ReadAttachment = (signal: AbortSignal) => Promise<Blob>;
type Kind = 'image' | 'video';
interface WorkspaceMediaProps {
  file: NativeMessagingAttachmentDisplay;
  kind: Kind;
  source: ReadAttachment;
  onDownload: () => void;
}

/** Offer previews only for admitted raster and video containers. Other formats retain the download action. */
export function workspaceMediaKind(file: NativeMessagingAttachmentDisplay): Kind | undefined {
  if (/\.svgz?$/i.test(file.name.trim())) return;
  switch (file.mimeType) {
    case 'image/jpeg': case 'image/png': case 'image/webp': case 'image/gif': return 'image';
    case 'video/mp4': case 'video/webm': case 'video/quicktime': return 'video';
  }
}

/** Use Zero playback controls directly because the public blog URL wrapper excludes private blob URLs. */
function PrivateVideo({ url, name, onError }: { url: string; name: string; onError: () => void }) {
  const media = useMediaController('video', {});
  const video = useRef<HTMLVideoElement>(null), attach = media.attach;
  // A fullscreen player covers document-level portals, including native tooltips.
  const container = media.fullscreen && document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : null;
  const playLabel = media.playing ? 'Pause video' : 'Play video';
  useLayoutEffect(() => {
    const node = video.current!;
    attach(node);
    node.src = url;
    return () => {
      node.pause();
      node.removeAttribute('src');
      node.load();
    };
  }, [url, attach]);
  return <BlogMediaContext.Provider value={media}>
    <VideoPlayerContent className="zero-messaging-video" ref={media.attachFrame}>
      <video ref={video} aria-label={name} playsInline preload="metadata" onError={onError} />
      <VideoPlayerControlBar>
        <MessagingTooltip label={playLabel} container={container}>
          <VideoPlayerPlayButton animateIcon={false} aria-label={playLabel} />
        </MessagingTooltip>
        <VideoPlayerTimeDisplay aria-live="off" format={media.duration ? 'both' : 'elapsed'} />
        <MessagingTooltip label={media.muted || media.volume === 0 ? 'Unmute video' : 'Mute video'} container={container}>
          <VideoPlayerMuteButton animateIcon={false} />
        </MessagingTooltip>
        {document.fullscreenEnabled && <MessagingTooltip label={media.fullscreen ? 'Exit fullscreen' : 'Fullscreen video'} container={container}>
          <VideoPlayerFullscreenButton animateIcon={false} />
        </MessagingTooltip>}
        <VideoPlayerTimeRange aria-label="Seek video" />
      </VideoPlayerControlBar>
      {media.failed && <span role="status">Playback unavailable. Try downloading the video.</span>}
    </VideoPlayerContent>
  </BlogMediaContext.Provider>;
}

/** Own each authorized read and object URL for exactly one open preview, including hidden mobile panes. */
export function WorkspaceMedia({ file, kind, source, onDownload }: WorkspaceMediaProps) {
  const root = useRef<HTMLDivElement>(null), toggle = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<{ file: NativeMessagingAttachmentDisplay; read: ReadAttachment; url?: string } | 'failed' | null>(null);
  const open = view && view !== 'failed' && view.file === file ? view : null;
  const read = open?.read;
  useLayoutEffect(() => {
    if (!read) return;
    const node = root.current!, stop = new AbortController();
    let url: string | undefined;
    /** Drop private bytes synchronously, even if page suspension delays the next React commit. */
    function release() {
      stop.abort();
      observer?.disconnect();
      if (url) URL.revokeObjectURL(url);
      url = undefined;
    }
    /** Cancel and close a pending or loaded preview before leaving this page. */
    function hide() {
      release();
      setView(null);
    }
    /** A mobile conversation pane may hide while the page stays visible. */
    function checkVisible() {
      if (document.hidden || !node.getClientRects().length) hide();
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(checkVisible);
    observer?.observe(node);
    document.addEventListener('visibilitychange', checkVisible, { signal: stop.signal });
    window.addEventListener('pagehide', hide, { signal: stop.signal });
    checkVisible();
    if (!stop.signal.aborted) {
      void read(stop.signal).then(async blob => {
        stop.signal.throwIfAborted();
        // Check the signature without extension fallback. Never give an SVG or document a preview URL.
        const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
        stop.signal.throwIfAborted();
        if (blob.size !== file.sizeBytes || blob.type !== file.mimeType || header.length < 12
          || detectMimeType(header) !== file.mimeType) throw new Error('Unsupported attachment preview.');
        checkVisible();
        if (stop.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setView({ file, read, url });
      }).catch(() => { if (!stop.signal.aborted) setView('failed'); });
    }
    return release;
  }, [file, read]);

  /** Close on Escape without moving focus to an unrelated message after the controls unmount. */
  function dismiss() {
    setView(null);
    toggle.current?.focus({ preventScroll: true });
  }
  const Icon = open ? X : kind === 'image' ? Eye : Play;
  const action = open ? 'Close preview' : `View ${kind}`;
  return <Card className="zero-messaging-media" density="compact" ref={root}
    onKeyDown={event => { if (open && event.key === 'Escape' && !document.fullscreenElement) { event.preventDefault(); dismiss(); } }}>
    <div className="zero-messaging-media-actions">
      <Button ref={toggle} type="button" variant="ghost" animateIcon={false} aria-expanded={!!open}
        aria-label={`${action}, ${file.name}`} onClick={() => open ? dismiss() : setView({ file, read: source })}>
        <Icon aria-hidden="true" />
        <span><b>{file.name}</b><small>{action}</small></span>
      </Button>
      <MessagingTooltip label="Download attachment">
        <Button type="button" variant="ghost" size="icon" animateIcon={false} aria-label={`Download, ${file.name}`} onClick={onDownload}>
          <Download aria-hidden="true" />
        </Button>
      </MessagingTooltip>
    </div>
    {view === 'failed' && <span role="status">Preview unavailable. Try again or download the file.</span>}
    {open && !open.url && <span role="status">Loading preview…</span>}
    {open?.url && <CardMedia>
      {kind === 'image'
        ? <img src={open.url} alt={file.name} referrerPolicy="no-referrer" onError={() => setView('failed')} />
        : <PrivateVideo url={open.url} name={file.name} onError={() => setView('failed')} />}
    </CardMedia>}
  </Card>;
}
