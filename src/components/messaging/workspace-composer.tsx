'use client';
/** Adapt public and staff drafts to the composer without sharing activity or private uploads. */
import { useEffect, useLayoutEffect } from 'react';
import { useClientMaybe } from '../../frontend/client/client-context';
import type { InternalClient } from '../../frontend/client/sdk';
import { useMessagingTyping } from './use-messaging-typing';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import type { MessagingParticipant } from '../../messaging/presentation';
import type { MessagingPlainTextSubmit } from './workspace-extensions';
import type { MessagingComposerProps } from './messaging-composer';
import { hasMentionPicker, mentionTargets } from './workspace-mentions';
import { VoiceComposer } from './voice-composer';
import { ConversationTypingIndicator } from './conversation-activity';
import { Button } from '../ui/button';
import type { MessagingWorkspaceTyping } from './use-support-typing';
interface Props { onPlainTextSubmit?: MessagingPlainTextSubmit; controller: MessagingWorkspaceController; state: MessagingWorkspaceState; visibility: 'conversation' | 'staff'; disabled: boolean; active: boolean; publish: boolean; nativeTyping?: boolean; externalTyping?: MessagingWorkspaceTyping; participantFor(id: string): MessagingParticipant }
export function WorkspaceComposer(props: Props) {
  const client = useClientMaybe() as InternalClient | null;
  if (props.externalTyping) return <ExternalComposer {...props} typing={props.externalTyping} />;
  return client?.auth && props.nativeTyping !== false ? <NativeComposer {...props} /> : <ComposerBody {...props} />;
}
function ExternalComposer(props: Props & { typing: MessagingWorkspaceTyping }) {
  const uploading = props.state.uploads.some(file => file.state === 'uploading');
  useEffect(() => { if (props.disabled || !props.publish) props.typing.clearTyping(); }, [props.disabled, props.publish, props.typing.clearTyping]);
  useEffect(() => { if (!uploading || props.disabled || !props.publish) return;
    props.typing.markTyping('uploading'); const timer = setInterval(() => props.typing.markTyping('uploading'), 1500);
    return () => { clearInterval(timer); props.typing.clearTyping(); };
  }, [uploading, props.disabled, props.publish, props.typing.markTyping, props.typing.clearTyping]);
  return <><ConversationTypingIndicator participants={props.typing.participants} participantFor={props.participantFor} />
    {props.typing.error && <p role="status" className="zero-messaging-workspace-notice">{props.typing.error}</p>}<ComposerBody {...props} /></>;
}
function NativeComposer(props: Props) {
  const uploading = props.state.uploads.some(file => file.state === 'uploading');
  const typing = useMessagingTyping(props.state.selectedId!, { visibility: props.visibility, publish: props.publish && !props.disabled,
    activity: uploading ? 'uploading' : 'typing' });
  useEffect(() => {
    if (!uploading) return;
    typing.markTyping(); const timer = setInterval(typing.markTyping, 1500);
    return () => { clearInterval(timer); typing.clearTyping(); };
  }, [uploading, typing.markTyping, typing.clearTyping]);
  return <><ConversationTypingIndicator participants={typing.participants} participantFor={props.participantFor} />
    {typing.error && <p className="zero-messaging-workspace-notice" role="status">Typing is unavailable. Message sending has its own authorization.<Button size="xs" variant="ghost" onClick={() => { typing.resetError(); }}>Retry typing connection</Button></p>}
    <ComposerBody {...props} typing={typing} /></>;
}
/** Bind commands to the current conversation and visibility, even if a picker returns late. */
function ComposerBody({ controller, state, visibility, disabled, active, typing, participantFor, onPlainTextSubmit }: Props & { typing?: Pick<MessagingWorkspaceTyping, 'onTextChange' | 'clearTyping' | 'onCompositionStart' | 'onCompositionEnd'> }) {
  const owner = controller.continuity, id = state.conversation?.id;
  const self = owner && state.conversation?.participants.find(member => member.id === controller.userId);
  const admission = id && self ? JSON.stringify([id, self.joinedAt, self.role]) : undefined;
  const voiceSlot = owner && id && admission ? { owner, id, key: admission + visibility, visibility } : undefined;
  useLayoutEffect(() => {
    if (!owner || !id) return;
    const allowed = admission ? [admission + 'conversation'] : [];
    if (admission && self?.role === 'staff') allowed.push(admission + 'staff');
    owner.keepVoices(id, allowed);
  }, [owner, id, admission, self?.role]);
  const pending = state.draft.phase === 'sending' || state.draft.phase === 'unknown';
  const safe = (work: Promise<unknown>) => { void work.catch(() => {}); };
  const { text, mentions } = state.draft;
  const enabled = !state.draft.requiresAppDecision && visibility === 'conversation' && hasMentionPicker(state);
  const people = enabled && text.includes('@') ? mentionTargets(state, controller.userId) : [];
  const retained = mentions?.filter(m => people.some(person => person.id === m.userId && text.slice(m.start, m.start + m.length) === '@' + person.label));
  const stale = !pending && !state.loading && retained?.length !== mentions?.length;
  const composer: MessagingComposerProps = { value: text, onChange: (next, ranges) => controller.edit(next, state.selectedId, visibility, ranges),
    mentions, submitDisabled: stale,
    mentionTargets: enabled ? active && !pending ? people.map(person => ({ ...participantFor(person.id), ...person })) : [] : undefined,
    maxLength: state.capabilities?.maxMessageLength,
    disabled: disabled || state.draft.phase === 'unknown', sending: state.draft.phase === 'sending', files: state.uploads,
    onSubmit: () => safe(controller.send(false, visibility, state.selectedId, onPlainTextSubmit)),
    onAttach: state.draft.requiresAppDecision ? undefined : files => controller.addFiles(files, visibility, state.selectedId),
    onRemoveFile: id => safe(controller.removeFile(id)),
    onTyping: typing?.onTextChange, onStopTyping: typing?.clearTyping, onCompositionStart: typing?.onCompositionStart, onCompositionEnd: typing?.onCompositionEnd };
  return <>
    {stale && <p className="zero-messaging-workspace-notice" role="status">A mention is no longer available.
      <Button type="button" size="xs" variant="ghost" onClick={() => controller.edit(text, state.selectedId, visibility, retained)}>Keep as plain text</Button>
    </p>}
    {state.draft.error && <p role="alert" className="zero-messaging-workspace-notice">{state.draft.error}</p>}
    {state.draft.phase === 'unknown' && <div className="zero-messaging-workspace-tools"><Button size="sm" variant="outline" onClick={() => safe(controller.reconcileSend(state.selectedId))}>Check send result</Button>
      <Button size="sm" variant="ghost" onClick={() => safe(controller.send(true, visibility, state.selectedId))}>Retry same message</Button></div>}
    {state.uploads.some(file => file.state === 'failed') && <div className="zero-messaging-workspace-tools">{state.uploads.filter(file => file.state === 'failed').map(file =>
      <Button key={file.id} size="xs" variant="outline" disabled={pending} onClick={() => safe(controller.retryFile(file.id))}>Retry {file.name}</Button>)}</div>}
    <VoiceComposer composer={composer} slot={voiceSlot} active={active} maxBytes={state.capabilities?.maxUploadBytes ?? 0}
      stage={file => {
        const before = controller.getSnapshot().uploads.length;
        controller.addFiles([file], visibility, state.selectedId);
        return controller.getSnapshot().uploads.length > before;
      }} />
    <p className="zero-messaging-workspace-hint">{state.draft.requiresAppDecision
      ? 'Clear this draft to add attachments or mentions.'
      : <>Up to 10 supported files · {Math.floor((state.capabilities?.maxUploadBytes ?? 0) / 1024 / 1024)} MiB per file. Uploads use private conversation storage.</>}</p>
  </>;
}
