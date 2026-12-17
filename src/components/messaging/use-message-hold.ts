'use client';

/** Share the touch and pen gesture between participant buttons and selectable message text. */
import { useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from 'react';

const HOLD_MS = 450;
const MOVE_LIMIT_PX = 8;

/** Watch only a pending press. Leave scrolling, text selection and ordinary clicks to the browser. */
export function useMessageHold(onHold: () => void, enabled = true) {
  const pending = useRef<AbortController | null>(null);
  const held = useRef(false);
  const callback = useRef(onHold);
  useLayoutEffect(() => { callback.current = onHold; }, [onHold]);
  useLayoutEffect(() => () => pending.current?.abort(), [enabled]);

  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      pending.current?.abort();
      held.current = false;
      const { currentTarget: target, pointerType, pointerId, clientX, clientY } = event;
      if (!enabled || event.button !== 0 || !event.isPrimary || (pointerType !== 'touch' && pointerType !== 'pen')) return;
      const view = target.ownerDocument.defaultView;
      if (!view) return;
      const controller = new view.AbortController();
      pending.current = controller;
      const { signal } = controller;
      /** Release the timer and all of this press's listeners together. */
      const cancel = () => controller.abort();
      const timer = view.setTimeout(() => {
        cancel();
        const selection = view.getSelection();
        if (!target.isConnected || (selection && !selection.isCollapsed && selection.containsNode(target, true))) return;
        held.current = true;
        callback.current();
      }, HOLD_MS);
      signal.addEventListener('abort', () => { view.clearTimeout(timer); pending.current = null; }, { once: true });
      view.addEventListener('pointermove', move => {
        if (move.pointerId === pointerId && Math.hypot(move.clientX - clientX, move.clientY - clientY) > MOVE_LIMIT_PX) cancel();
      }, { capture: true, signal });
      for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture', 'scroll', 'dragstart', 'keydown']) {
        view.addEventListener(type, cancel, { capture: true, signal });
      }
      view.addEventListener('blur', cancel, { signal });
      target.ownerDocument.addEventListener('visibilitychange', cancel, { signal });
      target.addEventListener('pointerleave', cancel, { signal });
    },
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      const native = event.nativeEvent;
      if (held.current && 'pointerType' in native && (native.pointerType === 'touch' || native.pointerType === 'pen')) event.preventDefault();
    },
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      // A touch release can synthesize a click that immediately toggles the trigger closed.
      if (!held.current || event.detail === 0) return;
      held.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
