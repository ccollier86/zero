'use client';
/** One explicit download under the departed reader's period, separate from the live selection. */
import { useLayoutEffect, useRef, useState } from 'react';
import type { MessagingHistoryMessage } from '../../messaging/contracts';
import { Download } from '../animate-ui/icons/download';
import { Button } from '../ui/button';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';

/** A server-admitted message bounds the file. Each request still checks the period on the server. */
export function HistoryAttachment({ id, message, periodId, controller }: {
  id: string; message: MessagingHistoryMessage; periodId: string; controller: MessagingWorkspaceController;
}) {
  const [phase, setPhase] = useState<'idle' | 'busy' | 'error'>('idle');
  const pending = useRef<AbortController | null>(null);
  const index = message.attachmentIds.indexOf(id);
  useLayoutEffect(() => {
    setPhase('idle');
    return () => { pending.current?.abort(); pending.current = null; };
  }, [controller, periodId, id, message.id, message.revision, message.deleted, index]);
  if (index < 0 || message.deleted || message.visibility !== 'conversation') return null;

  /** Cancel on dismissal, access loss or a different search page. Never retry under the live group. */
  async function download() {
    if (pending.current || !controller.current()) return;
    const request = pending.current = new AbortController();
    const options = { historyPeriodId: periodId, signal: request.signal };
    setPhase('busy');
    try {
      const api = controller.source.attachments;
      const file = await api.get(message.conversationId, id, options);
      if (request.signal.aborted || !controller.current()) return;
      if (file.id !== id || file.messageId !== message.id || file.conversationId !== message.conversationId
        || file.visibility !== 'conversation' || file.state !== 'ready') throw new Error();
      const blob = await api.download(message.conversationId, id, options);
      if (request.signal.aborted || !controller.current()) return;
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url; link.download = file.fileName; link.rel = 'noopener'; link.click();
      } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
      setPhase('idle');
    } catch {
      if (!request.signal.aborted && controller.current()) setPhase('error');
    } finally { if (pending.current === request) pending.current = null; }
  }

  return <Button type="button" variant="ghost" size="sm" disabled={phase === 'busy'} onClick={() => { void download(); }}>
    <Download aria-hidden="true" />
    {phase === 'busy' ? 'Downloading…' : phase === 'error' ? 'Retry past attachment' : 'Download past attachment'} {index + 1}
  </Button>;
}
