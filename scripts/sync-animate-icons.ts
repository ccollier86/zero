/**
 * Regenerate the Zero icon modules from a reviewed Animate UI checkout.
 * bun scripts/sync-animate-icons.ts /path/to/animate-ui /path/to/registry.json
 * Use https://animate-ui.com/r/registry.json for the second argument.
 * Update the pin and review licensing, animated variants and any removals before syncing.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

const revision = 'bb02a8258a0d50908c940b9d2cf17ef89ce3400b';
const root = resolve(import.meta.dir, '..');
const output = join(root, 'src/components/animate-ui/icons');
const [source, manifest] = Bun.argv.slice(2);
if (!source || !manifest) throw new Error('Supply the Animate UI checkout and published registry.json.');
const git = (...args: string[]) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' }).trim();
if (git('rev-parse', 'HEAD') !== revision || git('status', '--porcelain', '--', 'apps/v2/registry')) {
  throw new Error('Expected the reviewed, clean Animate UI revision ' + revision);
}

type Node = ts.JsxElement | ts.JsxSelfClosingElement;
function shape(node: Node, depth = 0): string {
  const opening = ts.isJsxElement(node) ? node.openingElement : node;
  const kind = opening.tagName.getText();
  const tag = kind.replace(/^motion\./, '');
  const root = depth === 0;
  if (root ? kind !== 'motion.svg' : !/^(g|path|line|rect|polygon|circle)$/.test(tag)) throw new Error('Unexpected icon tag ' + kind);
  const attrs = new Map<string, string>();
  for (const prop of opening.attributes.properties) {
    if (ts.isJsxSpreadAttribute(prop) && root && prop.expression.getText() === 'props') continue;
    if (!ts.isJsxAttribute(prop) || !prop.initializer) throw new Error('Unexpected attribute ' + prop.getText());
    const value = prop.initializer;
    attrs.set(prop.name.getText(), ts.isJsxExpression(value) ? value.expression!.getText() : value.getText());
  }
  const fields: string[] = [];
  if (root) {
    const common = { xmlns: '"http://www.w3.org/2000/svg"', width: 'size', height: 'size', viewBox: '"0 0 24 24"', fill: '"none"', stroke: '"currentColor"', strokeWidth: '2' };
    for (const [key, value] of Object.entries(common)) {
      if (attrs.get(key) !== value) throw new Error('New SVG root convention for ' + key);
      attrs.delete(key);
    }
    if (attrs.get('strokeLinecap') === '"round"' && attrs.get('strokeLinejoin') === '"round"') {
      fields.push('rounded: true');
      attrs.delete('strokeLinecap');
      attrs.delete('strokeLinejoin');
    }
    if (attrs.get('className')?.includes('pathClassName')) {
      fields.push('normalizePath: true');
      attrs.delete('className');
    }
  } else fields.push("tag: '" + tag + "'");
  const layer = attrs.get('variants');
  if (layer) {
    if (!/^variants\.\w+$/.test(layer)) throw new Error('Unexpected variant ' + layer);
    fields.push("layer: '" + layer.split('.')[1] + "'");
    attrs.delete('variants');
  }
  if (attrs.has('animate') || attrs.has('initial')) {
    if (attrs.get('animate') !== 'controls' || attrs.get('initial') !== '"initial"' || (!root && !layer)) {
      throw new Error('Unexpected animation binding');
    }
    if (root) fields.push('controls: true');
    attrs.delete('animate');
    attrs.delete('initial');
  } else if (layer) fields.push('inherit: true');
  if (root && attrs.size) throw new Error('Unexpected SVG attributes ' + [...attrs.keys()]);
  if (attrs.size) fields.push('attrs: { ' + Array.from(attrs, ([key, value]) => key + ': ' + value).join(', ') + ' }');
  const children: string[] = [];
  if (ts.isJsxElement(node)) for (const child of node.children) {
    if (ts.isJsxText(child) && !child.text.trim()) continue;
    if (!ts.isJsxElement(child) && !ts.isJsxSelfClosingElement(child)) throw new Error('Unexpected child ' + child.getText());
    children.push(shape(child, depth + 1));
  }
  if (children.length) {
    const indent = '  '.repeat(depth + 1);
    fields.push((root ? 'parts' : 'children') + ': [\n' + indent + '  ' + children.join(',\n' + indent + '  ') + ',\n' + indent + ']');
  }
  return root ? '{\n  ' + fields.join(',\n  ') + ',\n}' : '{ ' + fields.join(', ') + ' }';
}

function adapt(path: string, family: string, slug: string) {
  const code = readFileSync(path, 'utf8');
  const file = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const original = code.match(/type (\w+)Props = IconProps<keyof typeof animations>;/)?.[1];
  const drawing = file.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === 'IconComponent');
  if (!drawing || !original) throw new Error('Unexpected component ' + path);
  let svg: ts.JsxElement | undefined;
  function find(node: ts.Node) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === 'motion.svg') svg = node;
    ts.forEachChild(node, find);
  }
  find(drawing);
  if (!svg) throw new Error('Missing SVG in ' + path);
  const huge = family === 'hugeicons';
  const id = (huge ? 'hugeicons-' : '') + slug, name = (huge ? 'Huge' : '') + original;
  // Keep timed callbacks, spring constants and custom layer indices. Do not
  // import, execute or copy the upstream React components into the package.
  const defs = file.statements.filter(s => s.pos < drawing.pos && (ts.isVariableStatement(s) || ts.isFunctionDeclaration(s)))
    .map(s => s.getText()).join('\n')
    // These builders only compute local variant tables. Let bundlers discard
    // unused tables even when they contain a loop or a spread.
    .replaceAll('(() => {', '/* @__PURE__ */ (() => {')
    .replaceAll('waves((', '/* @__PURE__ */ waves((');
  if (!defs.includes('const animations =')) throw new Error('Missing animation data in ' + path);
  const motion = id === 'paperclip'
    ? defs.replace('const animations =', 'const variants =') + "\nconst animations = { ...variants, 'default-loop': variants['draw-loop'] };"
    : defs;
  const module = [
    "'use client';",
    '// Generated by scripts/sync-animate-icons.ts from Animate UI ' + family + '/' + slug + '. See THIRD_PARTY_NOTICES.md.',
    "import type { Variants } from 'motion/react';",
    "import type { IconProps } from './icon';",
    "import { createAnimatedGlyph } from './animated-glyph';", '',
    motion, '',
    'type ' + name + 'Props = IconProps<keyof typeof animations>;',
    "const " + name + " = /* @__PURE__ */ createAnimatedGlyph('" + name + "', animations, " + shape(svg) + ');', '',
    'export { animations, ' + name + ', ' + name + ' as ' + name + 'Icon };',
    'export type { ' + name + 'Props, ' + name + 'Props as ' + name + 'IconProps };', '',
  ].join('\n');
  return { id, name, module, registry: 'icons-' + (huge ? 'hugeicons' : 'lucide') + '-' + slug };
}

const icons = ['icons', 'hugeicons'].flatMap(family => {
  const folder = join(source, 'apps/v2/registry', family);
  return readdirSync(folder, { withFileTypes: true })
    .filter(dir => dir.isDirectory() && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(dir.name))
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map(dir => adapt(join(folder, dir.name, 'index.tsx'), family, dir.name));
});
const items: { name: string }[] = JSON.parse(readFileSync(manifest, 'utf8')).items;
const offered = items.map(i => i.name).filter(n => n.startsWith('icons-')).sort();
if (offered.join() !== icons.map(i => i.registry).sort().join()) throw new Error('Published icon inventory and source disagree.');
const symbols = new Set(icons.flatMap(({ name }) => [name, name + 'Icon']));
if (symbols.size !== 2 * icons.length) throw new Error('Icon name or alias collision.');

const registry = join(output, 'registry.ts');
const barrel = join(output, 'index.ts');
const guide = join(root, 'docs-next/frontend/design-system/icons.md');
const oldRegistry = readFileSync(registry, 'utf8');
for (const [, symbol, id] of oldRegistry.matchAll(/import \{ (\w+) \} from '\.\/(.+)';/g)) {
  if (!icons.some(i => i.id === id && i.name === symbol)) throw new Error('Review missing or renamed icon ' + id);
}
const imports = icons.map(i => "import { " + i.name + " } from './" + i.id + "';").join('\n');
const entries = icons.map(i => "  '" + i.id + "': " + i.name + ",").join('\n');
const exports = icons.flatMap(({ id, name }) => [
  'export { ' + name + ', ' + name + "Icon } from './" + id + "';",
  'export type { ' + name + 'IconProps, ' + name + "Props } from './" + id + "';",
]).join('\n');
const table = icons.map(({ id, name }) => '| `' + id + '` | `' + name + '` | `' + name + 'Icon` |').join('\n');
for (const { id, module } of icons) writeFileSync(join(output, id + '.tsx'), module);
writeFileSync(registry, oldRegistry.replace(/import \{ \w+ \} from '[^']+';[\s\S]*?\n\nexport type ZeroAnimatedIconComponent/, imports + '\n\nexport type ZeroAnimatedIconComponent')
  .replace(/export const zeroAnimatedIcons = \{[\s\S]*?\n\} satisfies/, 'export const zeroAnimatedIcons = {\n' + entries + '\n} satisfies'));
writeFileSync(barrel, readFileSync(barrel, 'utf8').replace(/\nexport \{ \w+, \w+Icon \} from '[^']+';[\s\S]*$/, '\n' + exports + '\n'));
writeFileSync(guide, readFileSync(guide, 'utf8').replace(/\| `[a-z0-9-]+` \| `[A-Z][^`]+` \| `\w+Icon` \|[\s\S]*?\n\n/, table + '\n\n'));
console.log('Adapted ' + icons.length + ' verified registry items.');
