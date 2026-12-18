/** Keep a focused chat field above the keyboard without moving the page or the reader's transcript. */
export function watchComposerViewport(panel: HTMLElement) {
  let release: (() => void) | undefined;
  /** Release the previous field before fitting a new conversation or restoring the full panel. */
  function reset() {
    release?.();
    release = undefined;
  }
  /** Only an actual text field owns the keyboard. Buttons, menus and inactive chats need no observers. */
  function focus() {
    reset();
    const field = panel.querySelector<HTMLTextAreaElement>('.zero-messaging-composer textarea:focus');
    const content = field?.closest<HTMLElement>('.zero-messaging-composer-content');
    const footer = content?.parentElement, layout = panel.parentElement;
    if (field && content && footer && layout) release = followField(field, content, footer, panel, layout);
  }
  panel.addEventListener('focusin', focus);
  panel.addEventListener('focusout', reset);
  focus();
  return () => {
    panel.removeEventListener('focusin', focus);
    panel.removeEventListener('focusout', reset);
    reset();
  };
}

/** Reserve only the overlap with the unadjusted grid. A resizing keyboard can also resize the host. */
function followField(field: HTMLTextAreaElement, content: HTMLElement, footer: HTMLElement, panel: HTMLElement, layout: HTMLElement) {
  const visual = window.visualViewport;
  const stop = new AbortController(), options = { signal: stop.signal };
  let frame: number | undefined;
  /** Account for browser pan and the grid border. Let the browser own pinch zoom. */
  const fit = () => {
    if (!visual || stop.signal.aborted) return;
    const bottom = visual.offsetTop + visual.height;
    const overlap = Math.abs(visual.scale - 1) < 0.01 && bottom < window.innerHeight - 1
      ? Math.ceil(layout.getBoundingClientRect().top + layout.clientTop + layout.clientHeight - bottom) : 0;
    if (overlap > 0) panel.style.setProperty('--zero-messaging-keyboard', overlap + 'px');
    else panel.style.removeProperty('--zero-messaging-keyboard');
  };
  /** Combine pan and resize events before painting the next keyboard position. */
  const schedule = () => {
    if (frame === undefined) frame = requestAnimationFrame(() => { frame = undefined; fit(); });
  };
  /** Follow outer scrollers without measuring on transcript or textarea scrolls. */
  const moved = (event: Event) => {
    if (event.target instanceof Node && event.target.contains(layout)) schedule();
  };
  /** A typing indicator or notice can grow inside the capped footer without resizing the footer itself. */
  const reveal = () => {
    if (footer.scrollHeight <= footer.clientHeight) return;
    const clip = footer.getBoundingClientRect(), row = field.getBoundingClientRect();
    if (row.bottom > clip.bottom) footer.scrollTop += Math.ceil(row.bottom - clip.bottom);
    else if (row.top < clip.top) footer.scrollTop -= Math.ceil(clip.top - row.top);
  };
  const controls = new ResizeObserver(reveal);
  controls.observe(footer);
  controls.observe(content);
  controls.observe(field);
  // The full-screen modal tracks the visual viewport, including zoom. Never reserve that overlap twice.
  if (layout.closest('[data-slot="floating-chat"]')) return () => controls.disconnect();
  const host = new ResizeObserver(fit);
  host.observe(layout);
  // Removing a scroller can restore the grid's position without a final scroll or resize event.
  const exposure = new IntersectionObserver(fit, { threshold: 1 });
  exposure.observe(layout);
  visual?.addEventListener('resize', schedule, options);
  visual?.addEventListener('scroll', schedule, options);
  window.addEventListener('resize', schedule, options);
  window.addEventListener('scroll', moved, { ...options, capture: true, passive: true });
  fit();
  return () => {
    stop.abort();
    host.disconnect();
    exposure.disconnect();
    controls.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
    panel.style.removeProperty('--zero-messaging-keyboard');
  };
}
