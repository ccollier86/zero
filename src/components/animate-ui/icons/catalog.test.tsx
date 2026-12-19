import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import * as pack from '../../../frontend/icons';
import { animations as paperclip } from './paperclip';
import { ZeroIcon, zeroAnimatedIcons, zeroAnimatedIconNames, type ZeroAnimatedIconName } from './index';

const names = pack as Record<string, unknown>;
const publicName = (id: string) => id === 'axis-3d' ? 'Axis3D' : id.replace(/^hugeicons-/, 'huge-')
  .replace(/(?:^|-)(\w)/g, (_, letter: string) => letter.toUpperCase());

test('each offered icon has both named aliases and a distinct registry entry', () => {
  expect(zeroAnimatedIconNames).toHaveLength(773);
  expect(zeroAnimatedIconNames.filter(id => id.startsWith('hugeicons-'))).toHaveLength(381);
  expect(new Set(Object.values(zeroAnimatedIcons)).size).toBe(773);
  expect(Object.isFrozen(zeroAnimatedIconNames)).toBe(true);
  for (const id of zeroAnimatedIconNames) {
    const name = publicName(id);
    expect(names[name], id).toBe(zeroAnimatedIcons[id]);
    expect(names[name + 'Icon'], id).toBe(zeroAnimatedIcons[id]);
  }
  expect(paperclip['default-loop']).toBe(paperclip['draw-loop']);
});

test('all registry entries render themed SVGs through ZeroIcon on the server', () => {
  for (const name of zeroAnimatedIconNames) {
    const svg = renderToStaticMarkup(
      <ZeroIcon name={name} aria-label={name} size={21} strokeWidth={1.75} className="test-theme" />,
    );
    expect(svg, name).toMatch(/^<svg .*<\/(?:svg)>$/);
    for (const attr of ['width="21"', 'height="21"', 'viewBox="0 0 24 24"', 'stroke="currentColor"',
      'stroke-width="1.75"', 'test-theme', 'aria-label="' + name + '"']) expect(svg, name).toContain(attr);
    expect(svg, name).toMatch(/<(path|line|rect|circle|polygon)\b/);
    expect(svg, name).not.toMatch(/NaN|undefined|\[object Object\]/);
  }
}, 30000);

test('public types keep family and variant literals including previous options', () => {
  const name: ZeroAnimatedIconName = 'hugeicons-activity-01';
  const props: pack.HugeBellRingIconProps = { size: 17, animateOnHover: true };
  const clip: pack.PaperclipProps = { animation: 'default-loop' };
  expect(renderToStaticMarkup(<><pack.HugeBellRing {...props} /><pack.Paperclip {...clip} />
    <ZeroIcon name={name} /></>)).toContain('width="17"');
});

test('stroke animations reach every shape, including children of animated groups', () => {
  for (const name of zeroAnimatedIconNames) {
    for (const animate of ['path', 'path-loop'] as const) {
      const svg = renderToStaticMarkup(<ZeroIcon name={name} animate={animate} />);
      const shapes = svg.match(/<(path|line|rect|circle|polygon)\b[^>]+>/g) ?? [];
      expect(shapes.length, name).toBeGreaterThan(0);
      expect(shapes.every(shape => shape.includes('pathLength="1"')), name).toBe(true);
      expect(svg, name).toContain('stroke-dasharray:1_0');
    }
  }
}, 30000);

test('a fixed named import drops unrelated icons and their animation builders', async () => {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    target: 'browser',
    minify: true,
    external: ['react', 'react/*', 'motion/react', 'react-dom', 'react-dom/*', 'clsx', 'tailwind-merge', 'radix-ui'],
    plugins: [{
      name: 'single-icon-entry',
      setup(build) {
        build.onLoad({ filter: /catalog\.test\.tsx$/ }, () => ({
          contents: "export { Check } from '../../../frontend/icons';",
          loader: 'ts',
        }));
      },
    }],
  });
  expect(result.success).toBe(true);
  const code = await result.outputs[0]!.text();
  expect(code).toContain('Check');
  expect(code).not.toContain('HugeZoomOut');
  expect(code.length).toBeLessThan(35_000);
});
