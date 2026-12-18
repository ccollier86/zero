'use client';
/** Present app-authorized calling controls and reported outcomes in the current conversation header. */
import { useLayoutEffect, useRef, useState } from 'react';
// Zero's icon catalog does not yet include phone and video camera glyphs.
import { Phone, Video } from 'lucide-react';
import { Button } from '../ui/button';
import { MessagingTooltip } from './messaging-tooltip';
import { formatMediaTime } from '../blog/blog-media-controller';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import './workspace-calls.css';

/** A call projection owned by the application's calling service. */
export interface MessagingCall {
  conversationId: string;
  kind: 'audio' | 'video';
  status: 'ongoing' | 'missed' | 'ended';
  /** Connected time reported by the app. Omit when unavailable. */
  durationSeconds?: number;
}
type StartCall = (conversationId: string, signal: AbortSignal) => Promise<void> | void;

/** Supply only supported launch actions. The signal expires when the user leaves this scope. */
export interface MessagingCalls {
  audio?: StartCall;
  video?: StartCall;
  current?: MessagingCall;
}
interface Props { calls: MessagingCalls; conversationId: string; controller: MessagingWorkspaceController }

/** Recheck the live selection immediately before giving control to the application. */
function selectedConversation(controller: MessagingWorkspaceController, id: string) {
  if (!controller.current()) return;
  const { status, selectedId, loading, conversation } = controller.getSnapshot();
  if (status === 'ready' && !loading && selectedId === id && conversation?.id === id
    && (conversation.kind === 'direct' || conversation.kind === 'group')) return conversation;
}

/** Show only supplied time, with at most two hour digits. A missed call has no connected duration. */
function callLabel({ kind, status, durationSeconds }: MessagingCall) {
  if (kind !== 'audio' && kind !== 'video') return;
  if (status === 'missed') return `Missed ${kind} call`;
  if (status !== 'ongoing' && status !== 'ended') return;
  const label = status === 'ongoing' ? `Ongoing ${kind} call` : kind === 'audio' ? 'Audio call ended' : 'Video call ended';
  return typeof durationSeconds === 'number' && durationSeconds >= 0 && durationSeconds < 100 * 3600
    ? `${label} · ${formatMediaTime(durationSeconds)}` : label;
}

/** Share a launch lock across both controls. A resolved action alone never implies a connected call. */
export function useWorkspaceCallActions({ calls, conversationId, controller }: Props) {
  const conversation = selectedConversation(controller, conversationId);
  const current = calls.current?.conversationId === conversationId ? calls.current : undefined;
  const ongoing = current?.status === 'ongoing';
  const audio = typeof calls.audio === 'function', video = typeof calls.video === 'function';
  const enabled = !!conversation && !conversation.archived && (audio || video);
  const scope = useRef<{ abort: AbortController; pending: boolean; revision: number } | null>(null);
  const [feedback, setFeedback] = useState<'audio' | 'video' | 'reported' | 'unknown' | null>(null);
  useLayoutEffect(() => {
    setFeedback(null);
    if (!enabled) return;
    const abort = new AbortController();
    scope.current = { abort, pending: false, revision: 0 };
    return () => { scope.current = null; abort.abort(); };
  }, [controller, conversationId, enabled]);
  useLayoutEffect(() => {
    // Prefer a provider transition to local launch text, but keep the launch lock until settlement.
    if (scope.current) scope.current.revision++;
    setFeedback(previous => previous === 'unknown' ? null : previous && current ? 'reported' : previous);
  }, [current?.kind, current?.status]);

  /** Launch once per gesture and keep provider details out of the shared UI. */
  async function start(kind: MessagingCall['kind']) {
    const owner = scope.current, action = calls[kind];
    if (!owner || owner.pending || ongoing || !action || selectedConversation(controller, conversationId)?.archived !== false) return;
    const revision = owner.revision;
    owner.pending = true;
    setFeedback(kind);
    let failed = false;
    try { await action(conversationId, owner.abort.signal); } catch { failed = true; }
    if (scope.current !== owner) return;
    owner.pending = false;
    setFeedback(failed && owner.revision === revision && selectedConversation(controller, conversationId)?.archived === false
      ? 'unknown' : null);
  }

  const pending = feedback !== null && feedback !== 'unknown';
  const disabled = !enabled || ongoing || pending;
  const status = ongoing || !feedback || feedback === 'reported' ? current?.status : pending ? 'starting' : 'unknown';
  const label = status === 'starting' ? `Starting ${feedback} call…`
    : status === 'unknown' ? 'Call start unconfirmed' : current && callLabel(current);
  return { visible: !!conversation, audio, video, disabled, status, label, start };
}

/** Add supported buttons beside native conversation actions without creating a second header. */
export function WorkspaceCalls(props: Props) {
  const { visible, audio, video, disabled, status, label, start } = useWorkspaceCallActions(props);
  if (!visible) return null;
  return <>
    {label && <span className="zero-messaging-call-status" role="status" data-call-status={status}>{label}</span>}
    {audio && <MessagingTooltip label="Start audio call" disabled={disabled}>
      <Button type="button" className="zero-messaging-call-button" size="icon-sm" variant="ghost" animateIcon={false} aria-label="Start audio call"
        disabled={disabled} onClick={() => { void start('audio'); }}><Phone aria-hidden="true" /></Button>
    </MessagingTooltip>}
    {video && <MessagingTooltip label="Start video call" disabled={disabled}>
      <Button type="button" className="zero-messaging-call-button" size="icon-sm" variant="ghost" animateIcon={false} aria-label="Start video call"
        disabled={disabled} onClick={() => { void start('video'); }}><Video aria-hidden="true" /></Button>
    </MessagingTooltip>}
  </>;
}
