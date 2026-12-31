'use client';
/** Consent and acknowledged times are read on demand and scoped to the open direct conversation. */
import { useUserTimeZone } from '../../frontend/client/user-time-zone';
import { useEffect, useId, useRef, useState } from 'react';
import type { MessagingReadSharing } from '../../messaging/contracts';
import { Clock } from '../animate-ui/icons/clock';
import { Button } from '../ui/button';
import { Switch } from '../ui/switch';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';

interface Scope { controller: MessagingWorkspaceController; conversationId: string; revision: number }

/** The live revision invalidates an open panel if either person withdraws consent. */
function current({ controller, conversationId, revision }: Scope) {
  const state = controller.getSnapshot();
  return controller.current() && state.selectedId === conversationId && state.conversation?.id === conversationId
    && state.conversation.kind === 'direct' && state.conversation.revision === revision && state.live === 'connected';
}

/** Only an explicit switch change writes a new preference. An uncertain response requires a fresh read. */
export function WorkspaceReadSharing(scope: Scope) {
  const id = useId(), description = useId();
  const [choice, setChoice] = useState<MessagingReadSharing>();
  const [phase, setPhase] = useState<'checking' | 'ready' | 'saving' | 'unavailable' | 'unknown'>('checking');
  const [attempt, retry] = useState(0);
  const active = useRef<AbortController | null>(null);
  const { controller, conversationId, revision } = scope;
  useEffect(() => {
    const abort = active.current = new AbortController();
    setChoice(undefined); setPhase('checking');
    void controller.source.conversations.readSharing(conversationId, { signal: abort.signal }).then(value => {
      if (!abort.signal.aborted && current(scope)) { setChoice(value); setPhase('ready'); }
    }).catch(() => { if (!abort.signal.aborted && current(scope)) setPhase('unavailable'); });
    return () => { active.current = null; abort.abort(); };
  }, [controller, conversationId, revision, attempt]);

  /** Compare the caller's revision and display only server-confirmed consent. */
  async function change(enabled: boolean) {
    const abort = active.current;
    if (!choice || choice.policy === 'required' || !abort || !current(scope) || phase !== 'ready' || enabled === choice.enabled) return;
    setPhase('saving');
    try {
      const updated = await controller.source.conversations.setReadSharing(conversationId, enabled, choice.revision,
        { requestId: crypto.randomUUID(), signal: abort.signal });
      if (!abort.signal.aborted && current(scope)) { setChoice(updated); setPhase('ready'); }
    } catch {
      if (!abort.signal.aborted && current(scope)) { setChoice(undefined); setPhase('unknown'); }
    }
  }

  // The server may have changed policy since this client loaded capabilities.
  if (choice?.policy === 'required' || phase === 'checking') return null;
  return <div className="zero-messaging-read-sharing">
    <label htmlFor={id}><Clock aria-hidden="true" /><span>Share read times</span>
      {choice && <Switch id={id} checked={choice.enabled} aria-describedby={description}
        disabled={phase !== 'ready'} onCheckedChange={value => { void change(value); }} />}
    </label>
    <p id={description} role="status">
      {phase === 'saving' ? 'Saving…'
        : phase === 'unknown' ? 'Change unconfirmed. Check the saved preference.'
        : phase === 'unavailable' ? 'Read sharing is currently unavailable.'
        : choice?.mutual ? 'Both of you share read times for new messages. Either person can turn this off.'
        : 'Read times appear for new messages only when both people opt in.'}
    </p>
    {(phase === 'unavailable' || phase === 'unknown') && <Button type="button" size="sm" variant="outline"
      onClick={() => retry(value => value + 1)}>Check preference</Button>}
  </div>;
}

/** Fetch only for an open, own-message detail. Never derive a time from delivery or an unread count. */
export function MessageReadTime({ messageId, ...scope }: Scope & { messageId: string }) {
  const { controller, conversationId, revision } = scope;
  const [readAt, setReadAt] = useState<number | null>(null);
  useEffect(() => {
    let abort: AbortController | undefined, stop: (() => void) | undefined;
    /** A background tab cannot keep an old disclosure across a permission change. */
    function refresh() {
      abort?.abort(); stop?.(); stop = undefined;
      setReadAt(null);
      if (document.hidden || !current(scope)) return;
      const request = abort = new AbortController();
      const receive = (result: { readAt: number | null }) => {
        if (!request.signal.aborted && current(scope) && !document.hidden) setReadAt(result.readAt);
      };
      const hide = () => { if (!request.signal.aborted) setReadAt(null); };
      try {
        if (controller.source.watchReadTime) {
          stop = controller.source.watchReadTime(conversationId, messageId, receive, {
            signal: request.signal, onError: hide, onConnection: state => { if (state !== 'connected') hide(); },
          });
        } else void controller.source.conversations.readTime(conversationId, messageId, { signal: request.signal }).then(receive, hide);
      } catch { hide(); }
    }
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => { document.removeEventListener('visibilitychange', refresh); abort?.abort(); stop?.(); };
  }, [controller, conversationId, messageId, revision]);
  return readAt !== null && current(scope) ? <ReadTimeLabel readAt={readAt} /> : null;
}

/** One accessible, localized read time for mutual watches and required page projections. */
export function ReadTimeLabel({ readAt }: { readAt: number }) {
  const timeZone = useUserTimeZone();
  const date = new Date(readAt);
  return Number.isFinite(date.getTime()) ? <div data-read-time="">Read <time dateTime={date.toISOString()}>
    {new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'full', timeStyle: 'long' }).format(date)}
  </time></div> : null;
}
