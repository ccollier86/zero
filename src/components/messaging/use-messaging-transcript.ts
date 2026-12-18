'use client';
/** Real viewport/focus observations drive following and the optional displayed-end read policy. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStickToBottom } from 'use-stick-to-bottom';
import { watchComposerViewport } from './workspace-keyboard';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
/** Preserve the reader's position through history changes and composer reflow, separately from read confirmation. */
export function useMessagingTranscript(controller: MessagingWorkspaceController, state: MessagingWorkspaceState, readPolicy: 'visible-end' | 'manual') {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null), end = useRef<HTMLDivElement>(null);
  const scope = useMemo(() => ({ controller, id: state.selectedId }), [controller, state.selectedId]);
  const position = useRef({ scope: null as typeof scope | null, following: true, anchorId: null as string | null,
    anchorTop: 0, height: 0, content: 0, through: 0 });
  // A lost anchor can leave a short newly admitted view at its end. Require an explicit return to latest.
  const held = useRef<typeof scope | null>(null);
  const [away, setAway] = useState<{ scope: typeof scope; through: number } | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const following = away?.scope !== scope;
  const { scrollRef, contentRef, scrollToBottom, stopScroll } = useStickToBottom({ initial: false });
  const jump = useRef<symbol | null>(null);
  const focusFence = useRef<boolean | null>(null);
  const last = state.messages.at(-1)?.sequence;
  // Count only the newly admitted suffix. Sequence gaps cannot tell us who sent or can see a message.
  const newCount = useMemo(() => {
    if (!away || away.scope !== scope || state.hasNewer) return 0;
    let count = 0;
    for (let index = state.messages.length - 1; index >= 0; index--) {
      const row = state.messages[index]!;
      if (row.sequence <= away.through) break;
      if (row.conversationId === scope.id && !row.deleted && row.authorId !== controller.userId) count++;
    }
    return count;
  }, [away, scope, state.messages, state.hasNewer, controller]);

  /** Measure relative to the transcript, so wrapping header text cannot change the saved offset. */
  const capture = useCallback(() => {
    if (!viewport?.clientHeight || jump.current) return;
    const snapshot = controller.getSnapshot();
    if (!scope.id || snapshot.selectedId !== scope.id || !snapshot.conversation || snapshot.loading) return;
    const nearEnd = held.current !== scope && !snapshot.hasNewer && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 48;
    const top = viewport.getBoundingClientRect().top;
    const anchor = visibleAnchor(viewport, top);
    const prior = position.current;
    const returning = prior.scope !== scope ? controller.continuity?.anchor(scope.id) : undefined;
    const through = prior.scope === scope && !prior.following
      ? prior.through : returning?.through ?? snapshot.messages.at(-1)?.sequence ?? 0;
    if (prior.scope !== scope || prior.following !== nearEnd) {
      setAway(nearEnd ? null : { scope, through });
    }
    position.current = { scope, following: nearEnd, through, height: viewport.clientHeight, content: viewport.scrollHeight,
      anchorId: anchor?.dataset.messageId ?? null,
      anchorTop: anchor ? anchor.getBoundingClientRect().top - top : 0 };
    if (nearEnd) controller.continuity?.remember(scope.id);
    else if (anchor?.dataset.messageId) controller.continuity?.remember(scope.id, {
      id: anchor.dataset.messageId, sequence: Number(anchor.dataset.messageSequence), offset: position.current.anchorTop, through,
    });
    controller.setFollowing(nearEnd, scope.id);
    if (anchor) controller.observeVisible(Number(anchor.dataset.messageSequence), scope.id);
  }, [viewport, controller, scope]);
  /** Cancel a spring on reader input or when the initiating conversation leaves the screen. */
  const interrupt = useCallback(() => {
    if (!jump.current) return;
    jump.current = null;
    stopScroll();
    capture();
  }, [capture, stopScroll]);
  /** Restore only an existing anchor or a reader who was already following the end. */
  const restore = useCallback(() => {
    if (!viewport?.clientHeight) { interrupt(); return; }
    if (jump.current) return;
    const old = position.current;
    const returning = old.scope !== scope && scope.id ? controller.continuity?.anchor(scope.id) : undefined;
    const id = returning?.id ?? (old.scope === scope && !old.following ? old.anchorId : null);
    if (!id && (old.scope !== scope || old.following)) viewport.scrollTop = viewport.scrollHeight;
    else if (id) {
      const anchor = [...viewport.querySelectorAll<HTMLElement>('[data-message-id]')].find(element => element.dataset.messageId === id);
      if (anchor) {
        const offset = returning?.offset ?? old.anchorTop;
        viewport.scrollTop += anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top - offset;
      } else if (returning && !controller.getSnapshot().loading) {
        viewport.scrollTop = 0;
        held.current = scope;
      }
    }
    capture();
  }, [viewport, scope, capture, interrupt]);
  useLayoutEffect(restore, [restore, state.messages, state.hasNewer, state.loading]);
  useLayoutEffect(() => {
    const content = end.current?.parentElement;
    if (!viewport || !content) return;
    // Give the library the real Radix nodes for explicit jumps. Our 48px policy and history
    // anchor own resize and scroll events, independently of the library's automatic 70px lock.
    scrollRef.current = viewport;
    contentRef.current = content;
    const observer = new ResizeObserver(restore);
    observer.observe(viewport);
    observer.observe(content);
    /** A layout-induced scroll can precede ResizeObserver. Preserve the pre-reflow anchor in that case. */
    function scrolled() {
      if (viewport!.clientHeight !== position.current.height || viewport!.scrollHeight !== position.current.content) restore();
      else capture();
    }
    const stop = new AbortController(), options = { passive: true, signal: stop.signal };
    viewport.addEventListener('scroll', scrolled, options);
    for (const event of ['pointerdown', 'touchstart', 'wheel', 'keydown']) viewport.addEventListener(event, interrupt, options);
    document.addEventListener('visibilitychange', interrupt, options);
    return () => {
      stop.abort();
      observer.disconnect();
      if (jump.current) { jump.current = null; stopScroll(); }
      scrollRef.current = contentRef.current = null;
    };
  }, [viewport, restore, capture, interrupt, contentRef, scrollRef, stopScroll]);

  useLayoutEffect(() => {
    const panel = viewport?.closest<HTMLElement>('.zero-messaging-main');
    if (panel) return watchComposerViewport(panel);
  }, [viewport, scope]);
  useEffect(() => {
    if (!viewport || !end.current || !last || !following || readPolicy !== 'visible-end' || state.loading || !state.conversation) return;
    if (focusFence.current === null) focusFence.current = document.hasFocus();
    let visible = false, timer: ReturnType<typeof setTimeout> | undefined, focusFrame: number | undefined;
    const onScreen = () => {
      if (!end.current) return false;
      const rect = end.current.getBoundingClientRect(), root = viewport.getBoundingClientRect();
      const visual = window.visualViewport, top = visual?.offsetTop ?? 0;
      return rect.top >= Math.max(top, root.top) && rect.bottom <= Math.min(top + (visual?.height ?? window.innerHeight), root.bottom);
    };
    const eligible = () => visible && !jump.current && held.current !== scope && !state.hasNewer && focusFence.current === true && onScreen() && document.visibilityState === 'visible' && document.hasFocus() && viewport.clientHeight > 0
      && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 48;
    const check = () => {
      clearTimeout(timer);
      if (eligible()) timer = setTimeout(() => { if (eligible()) void controller.markPresented(last, state.selectedId); }, 750);
    };
    // A blur event cancels admission immediately, even if the browser's focus
    // getter has not caught up in this event turn. Resample only after an actual
    // focus transition or trusted input, never on an idle timer. A subsequent
    // blur cancels the pending frame and the full visible/focused dwell restarts.
    const cancelFocus = () => { if (focusFrame !== undefined) cancelAnimationFrame(focusFrame); focusFrame = undefined; };
    const blur = () => { cancelFocus(); focusFence.current = false; check(); };
    const focus = () => {
      cancelFocus(); focusFence.current = document.hasFocus(); check();
      focusFrame = requestAnimationFrame(() => { focusFrame = undefined; focusFence.current = document.hasFocus(); check(); });
    };
    const activity = (event: Event) => { if (event.isTrusted && focusFence.current !== true) focus(); };
    const observer = new IntersectionObserver(entries => { visible = entries[0]?.isIntersecting === true && entries[0].intersectionRatio === 1; check(); }, { root: viewport, threshold: 1 });
    observer.observe(end.current); document.addEventListener('visibilitychange', check); document.addEventListener('focusin', focus); window.addEventListener('focus', focus); window.addEventListener('blur', blur);
    document.addEventListener('pointerdown', activity); document.addEventListener('keydown', activity);
    window.addEventListener('scroll', check, { passive: true, capture: true }); window.addEventListener('resize', check);
    window.visualViewport?.addEventListener('resize', check); window.visualViewport?.addEventListener('scroll', check);
    return () => { clearTimeout(timer); cancelFocus(); observer.disconnect(); document.removeEventListener('visibilitychange', check); document.removeEventListener('focusin', focus); window.removeEventListener('focus', focus); window.removeEventListener('blur', blur);
      document.removeEventListener('pointerdown', activity); document.removeEventListener('keydown', activity);
      window.removeEventListener('scroll', check, true); window.removeEventListener('resize', check);
      window.visualViewport?.removeEventListener('resize', check); window.visualViewport?.removeEventListener('scroll', check); };
  }, [viewport, controller, scope, state.selectedId, state.conversation?.unreadCount, state.loading, state.hasNewer, following, last, readPolicy, readAttempt]);

  /** Animate within retained history. Rejoin the bounded head only when newer rows are held off-screen. */
  const latest = () => {
    const snapshot = controller.getSnapshot();
    if (!viewport?.clientHeight || !scope.id || snapshot.selectedId !== scope.id || jump.current) return;
    const ticket = jump.current = Symbol();
    held.current = null;
    controller.setFollowing(true, scope.id);
    if (snapshot.hasNewer) controller.latest(scope.id);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      || Number.parseFloat(getComputedStyle(viewport).getPropertyValue('--zero-theme-duration-fast')) === 0;
    void Promise.resolve(scrollToBottom(reduced ? 'instant' : 'smooth')).then(() => {
      if (jump.current !== ticket || controller.getSnapshot().selectedId !== scope.id) return;
      jump.current = null;
      capture();
    });
  };
  return { viewport, viewportRef: setViewport, endRef: end, following, latest, newCount, retryRead: () => setReadAttempt(value => value + 1) };
}
/** Binary-search the first visible message within Zero's bounded rendered transcript. */
function visibleAnchor(viewport: HTMLElement, top: number): HTMLElement | undefined {
  const rows = viewport.querySelectorAll<HTMLElement>('[data-message-id]'); let low = 0, high = rows.length;
  while (low < high) { const middle = (low + high) >>> 1; if (rows[middle]!.getBoundingClientRect().bottom <= top) low = middle + 1; else high = middle; }
  return rows[low];
}
