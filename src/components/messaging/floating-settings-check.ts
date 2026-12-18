/** Shared browser assertions for Conversation settings in a page, compact panel or phone overlay. */
import { expect } from 'bun:test';
import type { Locator } from 'playwright';

/** Check rendered artwork and the first line of text, including optional actions and wrapped labels. */
export async function checkFloatingSettings(dialog: Locator, options: { toggleMute?: boolean; variants?: boolean } = {}) {
  const actions = dialog.locator('.zero-messaging-settings-actions');
  await actions.getByRole('button', { name: 'Search messages', exact: true }).waitFor();
  if (options.toggleMute) {
    const mute = actions.getByRole('switch', { name: 'Mute conversation', exact: true });
    await mute.waitFor();
    const initial = await mute.getAttribute('aria-checked');
    if (initial !== 'true' && initial !== 'false') throw new Error('Mute switch has no checked state.');
    await actions.getByText('Mute conversation', { exact: true }).click();
    await mute.and(actions.locator('[aria-checked="' + (initial !== 'true') + '"]')).waitFor();
    await mute.press('Space');
    await mute.and(actions.locator('[aria-checked="' + initial + '"]')).waitFor();
  }
  for (const enlarged of options.variants ? [false, true] : [false]) {
    const results = await dialog.evaluate(async (el, enlarge) => {
      const panel = el as HTMLElement;
      const style = panel.style.cssText, mode = panel.getAttribute('data-zero-mode'), dark = panel.classList.contains('dark');
      try {
        if (enlarge) {
          panel.classList.add('dark');
          panel.setAttribute('data-zero-mode', 'dark');
          panel.style.direction = 'rtl';
          panel.style.setProperty('--zero-theme-radius-surface', '22px');
          panel.style.setProperty('--zero-type-control-size', '21px');
        }
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const list = panel.querySelector<HTMLElement>('.zero-messaging-settings-actions')!;
        const rtl = getComputedStyle(list).direction === 'rtl';
        const rows = [...list.querySelectorAll<HTMLElement>(':scope > button, :scope > .zero-inbox-mute, .zero-messaging-read-sharing > label')].map(row => {
          const icon = row.querySelector(':scope > svg')!.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(row.querySelector(':scope > span')!);
          const first = text.getClientRects()[0]!;
          const track = row.querySelector('[role=switch]')?.getBoundingClientRect();
          const box = row.getBoundingClientRect();
          return {
            icon: (icon.left + icon.right) / 2,
            label: rtl ? first.right : first.left,
            height: row.offsetHeight,
            overflow: row.scrollWidth - row.clientWidth,
            switchInset: track && (rtl ? track.left - box.left : box.right - track.right),
          };
        });
        return { rows, rtl, overflow: panel.scrollWidth - panel.clientWidth };
      } finally {
        if (enlarge) {
          panel.style.cssText = style;
          panel.classList.toggle('dark', dark);
          if (mode === null) panel.removeAttribute('data-zero-mode');
          else panel.setAttribute('data-zero-mode', mode);
        }
      }
    }, enlarged);
    if (enlarged) expect(results.rtl).toBe(true);
    expect(results.overflow).toBeLessThanOrEqual(1);
    expect(results.rows.length).toBeGreaterThan(0);
    const first = results.rows[0]!;
    for (const row of results.rows) {
      expect(Math.abs(row.icon - first.icon)).toBeLessThanOrEqual(1);
      expect(Math.abs(row.label - first.label)).toBeLessThanOrEqual(1);
      expect(row.height).toBeGreaterThanOrEqual(44);
      expect(row.overflow).toBeLessThanOrEqual(1);
      if (row.switchInset !== undefined) expect(row.switchInset).toBeGreaterThan(0);
    }
  }
}
