'use client';
/** Render a managed message with authorized file access, local time and scoped actions. */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { WorkspaceTimelineEntry } from './workspace-timeline';
import type { DurableMessage } from '../../messaging/contracts';
import type { MessagingParticipant, NativeMessagingAttachmentDisplay } from '../../messaging/presentation';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import { NativeMessageBubble } from './message-bubble';
import { Button } from '../ui/button';
import { MessageReadTime, ReadTimeLabel } from './workspace-read-times';
import { WorkspaceMessageActions } from './workspace-message-actions';
import { VoicePlayer } from './voice-player';
import { WorkspaceMedia, workspaceMediaKind } from './workspace-media';

/** Keep private attachment requests scoped to the selected conversation and message. */
export function WorkspaceMessage({ message, controller, participant, timeline, avatarActions, enter = false }: {
  message: DurableMessage; controller: MessagingWorkspaceController; participant: MessagingParticipant;
  timeline: WorkspaceTimelineEntry; avatarActions?: ReactNode; enter?: boolean;
}) {
  const [animateEntry] = useState(enter);
  const [attempt, setAttempt] = useState(0);
  const snapshot = controller.getSnapshot(), conversation = snapshot.conversation;
  const ids = JSON.stringify(message.attachmentIds), selection = snapshot.selectedId;
  // Retire old projections during render, before a new effect can fetch metadata for the same file ID.
  const scope = useMemo(() => ({ controller, selection, attempt, ids, id: message.id,
    conversationId: message.conversationId, deleted: message.deleted, visibility: message.visibility }),
  [controller, selection, attempt, ids, message.id, message.conversationId, message.deleted, message.visibility]);
  const [loaded, setLoaded] = useState<{ scope: typeof scope; files: readonly NativeMessagingAttachmentDisplay[]; signal: AbortSignal }>();
  const [failure, setFailure] = useState<typeof scope>();
  const files = loaded?.scope === scope ? loaded.files : [], failed = failure === scope;
  useEffect(() => {
    setLoaded(undefined); setFailure(undefined);
    if (message.deleted || !message.attachmentIds.length || selection !== message.conversationId) return;
    const stop = new AbortController();
    void Promise.all(message.attachmentIds.map(id => controller.source.attachments.get(message.conversationId, id, { signal: stop.signal }))).then(values => {
      if (stop.signal.aborted || !controller.current() || controller.getSnapshot().selectedId !== selection) return;
      if (values.some((row, index) => row.id !== message.attachmentIds[index] || row.conversationId !== message.conversationId
        || row.messageId !== message.id || row.visibility !== message.visibility || row.state !== 'ready')) throw new Error();
      setLoaded({ scope, signal: stop.signal, files: values.map(row => ({ id: row.id, conversationId: row.conversationId,
        name: row.fileName, mimeType: row.mimeType, sizeBytes: row.sizeBytes })) });
    }).catch(() => { if (!stop.signal.aborted && controller.current()) setFailure(scope); });
    return () => stop.abort();
  }, [scope]);

  /** Check the admitted message at both ends of an explicit read, including deletion during a download. */
  async function read(file: NativeMessagingAttachmentDisplay, signal?: AbortSignal) {
    if (loaded?.scope !== scope || !files.includes(file)) throw new DOMException('Attachment changed.', 'AbortError');
    const active = signal ? AbortSignal.any([signal, loaded.signal]) : loaded.signal;
    /** The controller checks selection epochs and the server independently checks live access. */
    function assertCurrent() {
      active.throwIfAborted();
      const snapshot = controller.getSnapshot();
      if (snapshot.selectedId !== file.conversationId || !snapshot.messages.some(row => row.id === message.id
        && row.conversationId === file.conversationId && row.visibility === message.visibility
        && !row.deleted && row.attachmentIds.includes(file.id))) throw new DOMException('Attachment changed.', 'AbortError');
    }
    assertCurrent();
    const blob = await controller.attachment(file.id, active);
    assertCurrent();
    return blob;
  }
  /** Preserve an independent, explicitly requested download even if a preview cannot be decoded. */
  async function download(file: NativeMessagingAttachmentDisplay) {
    try { const blob = await read(file); const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = file.name; link.rel = 'noopener'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { if (controller.current() && !loaded?.signal.aborted) setFailure(scope); }
  }
  /** Route ordinary files to the bubble's download control and keep private media behind a user action. */
  function attachment(file: NativeMessagingAttachmentDisplay) {
    const source = (signal: AbortSignal) => read(file, signal);
    const onDownload = () => { void download(file); };
    if (file.mimeType?.startsWith('audio/')) return <VoicePlayer name={file.name} source={source} onDownload={onDownload} />;
    const kind = workspaceMediaKind(file);
    return kind ? <WorkspaceMedia file={file} kind={kind} source={source} onDownload={onDownload} /> : null;
  }
  const own = message.authorId === controller.userId;
  const direct = conversation?.kind === 'direct' && conversation.id === selection
    && selection === message.conversationId && snapshot.live === 'connected' && message.visibility === 'conversation'
    && message.authorKind === 'user' && message.editedAt === null && !message.deleted;
  const required = snapshot.capabilities?.directReadReceipts === 'required';
  const receipt = direct && required && message.revision === 1
    && conversation.participants.some(member => member.kind === 'user' && member.id === message.authorId);
  const readAt = receipt && typeof message.readAt === 'number' && Number.isSafeInteger(message.readAt)
    && message.readAt >= message.createdAt && Number.isFinite(new Date(message.readAt).getTime()) ? message.readAt : null;
  return <div className="zero-messaging-workspace-message" data-visibility={message.visibility} data-message-entry={animateEntry || undefined}>
    {message.visibility === 'staff' && <small className="zero-messaging-private-note">Private team note</small>}
    <NativeMessageBubble sequence={message.sequence} own={own} incomingReceipt={!own && receipt} timeline={timeline} avatarActions={avatarActions}
      mentions={message.deleted ? undefined : message.mentions}
      message={{ id: message.id, author: participant, text: message.deleted ? 'Message removed' : message.text,
      createdAt: message.createdAt, edited: !!message.editedAt, attachments: message.deleted ? [] : files, reactions: message.deleted ? [] : message.reactions,
      delivery: readAt !== null ? 'read' : own || receipt ? 'accepted' : undefined }} onAttachment={file => { void download(file); }}
      detailsContent={readAt !== null ? <ReadTimeLabel readAt={readAt} /> : own && direct && !required && snapshot.capabilities?.readSharing
        ? <MessageReadTime key={conversation.revision} conversationId={conversation.id} messageId={message.id}
          revision={conversation.revision} controller={controller} /> : undefined}
      renderAttachment={attachment}
      onReaction={!message.deleted && !controller.getSnapshot().conversation?.archived && !controller.getSnapshot().command ? emoji => {
        void controller.changeMessage(message, 'reaction', emoji, !message.reactions.some(row => row.emoji === emoji && row.selected));
      } : undefined}
      actions={!message.deleted && !controller.getSnapshot().conversation?.archived ? <WorkspaceMessageActions message={message} controller={controller} /> : undefined} />
    {!failed && !message.deleted && message.attachmentIds.length > files.length && <small role="status">Loading attachments…</small>}
    {failed && <Button size="xs" variant="ghost" onClick={() => setAttempt(value => value + 1)}>Retry attachments</Button>}
  </div>;
}
