'use client';
/** Drop into the same private draft as the attachment picker. Sending remains a separate action. */
import { useLayoutEffect, useRef, useState, type DragEvent, type HTMLAttributes, type ReactNode } from 'react';
import { Upload } from '../animate-ui/icons/upload';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import './workspace-drop.css';

interface Props {
  controller: MessagingWorkspaceController;
  state: MessagingWorkspaceState;
  disabled: boolean;
}

/** React also bubbles events from portaled menus and dialogs. Only accept a drag over this panel. */
function fileDrag(event: DragEvent<HTMLDivElement>) {
  return event.currentTarget.contains(event.target as Node) && event.dataTransfer?.types.includes('Files');
}

/** Keep the first target for the entire gesture, including transitions between transcript children. */
export function useWorkspaceDrop({ controller, state, disabled }: Props): {
  mainProps: HTMLAttributes<HTMLDivElement>;
  overlay: ReactNode;
} {
  const { selectedId, visibility } = state;
  const drag = useRef<{ trigger: HTMLButtonElement | null; depth: number; abort: AbortController } | null>(null);
  const [active, setActive] = useState(false);
  const blocked = disabled || !selectedId || state.loading || !state.conversation || state.conversation.archived
    || state.draft.phase === 'sending' || state.draft.phase === 'unknown' || !state.capabilities?.maxUploadBytes;
  useLayoutEffect(() => {
    // Never redirect a pending drop, even when the user returns to the original chat or note.
    if (drag.current) drag.current.trigger = null;
    setActive(false);
  }, [controller, selectedId, visibility, blocked]);
  useLayoutEffect(() => () => drag.current?.abort.abort(), []);

  function clear() {
    drag.current?.abort.abort();
    drag.current = null;
    setActive(false);
  }
  function permitted(panel: HTMLDivElement) {
    const trigger = drag.current?.trigger;
    if (blocked || !trigger?.isConnected || trigger.disabled || !panel.contains(trigger) || !panel.getClientRects().length) return false;
    const live = controller.getSnapshot(), chat = live.conversation;
    if (live.status !== 'ready' || live.loading || live.selectedId !== selectedId || live.visibility !== visibility
      || !chat || chat.id !== selectedId || chat.archived || live.draft.phase === 'sending' || live.draft.phase === 'unknown') return false;
    const staff = chat.participants.some(member => member.id === controller.userId && member.role === 'staff');
    return visibility === 'staff' ? staff : !staff || chat.owner === 'human' && chat.ownerId === controller.userId;
  }
  const mainProps: HTMLAttributes<HTMLDivElement> = {
    onDragEnter(event) {
      if (!fileDrag(event)) return;
      event.preventDefault();
      if (drag.current) { drag.current.depth++; return; }
      const panel = event.currentTarget, abort = new AbortController();
      // Recording, waiting for permission and local voice review replace the keyed composer.
      const trigger = panel.querySelector<HTMLButtonElement>('[data-slot=messaging-composer] .zero-messaging-add:enabled');
      drag.current = { trigger, depth: 1, abort };
      if (!permitted(panel)) drag.current.trigger = null;
      else setActive(true);
      const doc = panel.ownerDocument;
      for (const event of ['dragend', 'drop', 'blur', 'pagehide']) doc.defaultView?.addEventListener(event, clear, { signal: abort.signal });
      doc.addEventListener('visibilitychange', clear, { signal: abort.signal });
    },
    onDragOver(event) {
      if (!fileDrag(event)) return;
      event.preventDefault();
      const accepted = permitted(event.currentTarget);
      event.dataTransfer.dropEffect = accepted ? 'copy' : 'none';
      if (!accepted && drag.current?.trigger) {
        drag.current.trigger = null;
        setActive(false);
      }
    },
    onDragLeave(event) {
      if (drag.current && event.currentTarget.contains(event.target as Node) && --drag.current.depth <= 0) clear();
    },
    onDrop(event) {
      if (!fileDrag(event)) return;
      event.preventDefault();
      const accepted = permitted(event.currentTarget);
      clear();
      if (!accepted) return;
      // The existing upload validator rejects unsupported or oversized batches atomically.
      const { files } = event.dataTransfer;
      controller.addFiles(files.length > 10 ? [] : Array.from(files), visibility, selectedId);
    },
  };
  return { mainProps, overlay: active && !blocked && <div role="status" className="zero-messaging-drop">
    <Upload aria-hidden="true" className="size-6" />
    <strong>{visibility === 'staff' ? 'Drop files into this private team note' : 'Drop files into this conversation'}</strong>
    <span>Review before sending</span>
  </div> };
}
