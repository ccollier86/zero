/**
 * client-bundle.test.ts
 *
 * Verifies Zero's app-owned client generation contracts. These tests cover
 * generated route artifacts plus browser asset emission/static serving. These
 * are not a substitute for installed official-build or real hydration checks.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { generateClientEntry, generateRouteManifest } from './client-bundle';
import { Elysia } from 'elysia';
import { createRouterPlugin } from './router-plugin';

describe('client bundle generated artifacts', () => {
  test('optional native sound assets keep their bytes and are served by the normal public build route', async () => {
    const root = await mkdtemp(join(tmpdir(), 'notification-public-assets-'));
    const appDir = join(root, 'app'), outDir = join(root, 'build');
    try {
      await mkdir(appDir);
      const result = await Bun.build({ entrypoints: [join(import.meta.dir, '../client/notification-sound-assets.ts')],
        target: 'browser', format: 'esm', splitting: true, naming: 'client.[hash].js', outdir: outDir });
      expect(result.success).toBe(true);
      const assets = result.outputs.filter(output => output.path.endsWith('.mp3'));
      expect(assets).toHaveLength(3);
      const app = new Elysia().use(createRouterPlugin({ appDir, outDir }));
      for (const output of assets) {
        const response = await app.handle(new Request('http://localhost/_build/' + basename(output.path)));
        expect(response.status).toBe(200); expect(response.headers.get('Content-Type')).toBe('audio/mpeg');
        expect(response.headers.get('Cache-Control')).toContain('immutable');
        const source = basename(output.path).startsWith('chat-message-') ? 'chat-message.mp3' : basename(output.path).startsWith('mention-') ? 'mention.mp3' : 'notification.mp3';
        const hash = (value: ArrayBuffer) => new Bun.CryptoHasher('sha256').update(value).digest('hex');
        expect(hash(await response.arrayBuffer())).toBe(hash(await Bun.file(join(import.meta.dir, '../client/sounds', source)).arrayBuffer()));
      }
      expect(await result.outputs.find(output => output.kind === 'entry-point')!.text()).toContain('import.meta.url');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  test('writes route manifest and client entry into the app generated directory', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'zero-client-bundle-'));
    const appDir = join(rootDir, 'app');
    const generatedDir = join(rootDir, '.zero', 'generated');

    try {
      await mkdir(join(appDir, 'about'), { recursive: true });
      await writeFile(
        join(appDir, 'layout.tsx'),
        "export default function Layout({ children }: any) { return children; }\n"
      );
      await writeFile(
        join(appDir, 'page.tsx'),
        "'use client';\nexport default function Home() { return null; }\n"
      );
      await writeFile(
        join(appDir, 'about', 'page.tsx'),
        "export default function About() { return null; }\n"
      );

      const manifestPath = generateRouteManifest({ appDir, generatedDir });
      const entryPath = generateClientEntry({ generatedDir });

      const manifest = await readFile(manifestPath, 'utf8');
      const entry = await readFile(entryPath, 'utf8');

      expect(manifestPath).toBe(join(generatedDir, 'route-manifest.ts'));
      expect(entryPath).toBe(join(generatedDir, 'client-entry.tsx'));
      expect(manifest).toContain("pattern: '/'");
      expect(manifest).toContain("load: () => import('@app/page')");
      expect(manifest).toContain("() => import('@app/layout')");
      expect(manifest).toContain('export const serverRoutes: string[] = ["/about"];');
      expect(entry).toContain("import { startHydration } from '@zero/framework/react/hydrate-runtime';");
      expect(entry).toContain("import { routes, serverRoutes } from './route-manifest';");
      expect(entry).toContain('startHydration({ routes, serverRoutes });');
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  test('marks routes under a client layout as client routes', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'zero-client-layout-'));
    const appDir = join(rootDir, 'app');
    const generatedDir = join(rootDir, '.zero', 'generated');

    try {
      await mkdir(appDir, { recursive: true });
      await writeFile(
        join(appDir, 'layout.tsx'),
        "'use client';\nexport default function Layout({ children }: any) { return children; }\n"
      );
      await writeFile(
        join(appDir, 'page.tsx'),
        "export default function Home() { return null; }\n"
      );

      const manifestPath = generateRouteManifest({ appDir, generatedDir });
      const manifest = await readFile(manifestPath, 'utf8');

      expect(manifest).toContain('export const serverRoutes: string[] = [];');
      expect(manifest).toContain("pattern: '/'");
      expect(manifest).toContain("load: () => import('@app/page')");
      expect(manifest).toContain("() => import('@app/layout')");
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  test('omits route group folders from generated client route patterns', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'zero-client-route-groups-'));
    const appDir = join(rootDir, 'app');
    const generatedDir = join(rootDir, '.zero', 'generated');

    try {
      await mkdir(join(appDir, '(public)'), { recursive: true });
      await mkdir(join(appDir, '(dashboard)', 'dashboard'), { recursive: true });
      await writeFile(
        join(appDir, 'layout.tsx'),
        "'use client';\nexport default function Root({ children }: any) { return children; }\n"
      );
      await writeFile(
        join(appDir, '(public)', 'layout.tsx'),
        "'use client';\nexport default function Public({ children }: any) { return children; }\n"
      );
      await writeFile(
        join(appDir, '(public)', 'page.tsx'),
        "'use client';\nexport default function Home() { return null; }\n"
      );
      await writeFile(
        join(appDir, '(dashboard)', 'layout.tsx'),
        "'use client';\nexport const config = { auth: 'required' };\nexport default function Dashboard({ children }: any) { return children; }\n"
      );
      await writeFile(
        join(appDir, '(dashboard)', 'dashboard', 'page.tsx'),
        "'use client';\nexport default function DashboardPage() { return null; }\n"
      );

      const manifestPath = generateRouteManifest({ appDir, generatedDir });
      const manifest = await readFile(manifestPath, 'utf8');

      expect(manifest).toContain("pattern: '/'");
      expect(manifest).toContain("pattern: '/dashboard'");
      expect(manifest).not.toContain("pattern: '/(public)'");
      expect(manifest).not.toContain("pattern: '/(dashboard)/dashboard'");
      expect(manifest).toContain("() => import('@app/(public)/layout')");
      expect(manifest).toContain("() => import('@app/(dashboard)/layout')");
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });
});
