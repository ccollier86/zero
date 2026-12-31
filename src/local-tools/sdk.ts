#!/usr/bin/env bun
/** The native SDKs have independent Git history. Only explicit install accesses GitHub. */
import { lstat, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const catalog = {
  swift: {
    repository: 'https://github.com/ccollier86/zero-swift.git',
    revision: 'e570b5b65c22e378d6c04ca9034ca8999bcffc6f',
    version: '0.1.0-dev', requires: 'Swift 6, iOS 18 or macOS 15',
  },
  rust: {
    repository: 'https://github.com/ccollier86/zero-rust.git',
    revision: 'a14c1feedd06d35cc09ee466f0f5f5cd2d9ff64d',
    version: '0.1.0-dev.1', requires: 'Rust 1.88, Rust 1.92 for the optional Tauri plugin',
  },
  android: {
    repository: 'https://github.com/ccollier86/zero-android.git',
    revision: '0c3018ebf565674720827d305595e1410388e775',
    version: '0.1.0-dev.1', requires: 'Kotlin 2.2.20, Android API 26+, compile SDK 36, Gradle 8.14.3, JDK 17+',
  },
} as const;
type Language = keyof typeof catalog;
type Pin = { repository: string; revision: string };
const usage = [
  'zero sdk list [--json]',
  'zero sdk setup <swift|rust|android>',
  'zero sdk install <swift|rust|android> <new-directory>',
  'zero sdk verify <swift|rust|android> <checkout>',
  'Use zero-sdk for the same commands outside a Zero app.',
  'Private GitHub access is required for download. Existing projects and server versions stay unchanged.',
].join('\n');

function setup(language: Language): string {
  const { repository, revision, requires } = catalog[language];
  if (language === 'android') {
    return [
      requires, repository, `Git revision ${revision}`,
      'From the Android project root',
      'zero-sdk install android ../zero-android',
      'zero-sdk verify android ../zero-android',
      'settings.gradle.kts',
      'includeBuild("../zero-android")',
      'app/build.gradle.kts · dependencies',
      `implementation("dev.zero:zero-android:${catalog.android.version}")`,
      'Use google() and mavenCentral(). See example/ for browser registration and lifecycle.',
    ].join('\n');
  }
  const source = `git = "${repository}", rev = "${revision}"`;
  const lines = language === 'swift' ? [
    'Package.swift · add to package dependencies',
    `.package(url: "${repository}", revision: "${revision}")`,
    'Add to target dependencies',
    '.product(name: "ZeroSwift", package: "zero-swift")',
    'Import ZeroSwift. See Guide.md in the checkout for Guardian setup.',
  ] : [
    'Cargo.toml · [dependencies]',
    `zero-sdk = { ${source} }`,
    '# Optional native desktop adapters and Tauri 2 plugin',
    `# zero-desktop = { ${source} }`,
    `# tauri-plugin-zero = { ${source} }`,
    'Sync is enabled by default. Enable avatar for image preparation.',
    'Keep fixture disabled in applications. See plugin/README.md for explicit Tauri permissions.',
  ];
  return [requires, ...lines, 'Register the exact browser callback and minimum scopes with Guardian.'].join('\n');
}

async function git(cwd: string, args: string[]): Promise<string> {
  const env: Record<string, string | undefined> = { ...Bun.env, GIT_TERMINAL_PROMPT: '0' };
  // A caller running inside another Git operation must not redirect our checkout.
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) {
    delete env[key];
  }
  try {
    const child = Bun.spawn(['git', '--no-optional-locks', ...args], {
      cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: 120_000, maxBuffer: 1024 * 1024,
    });
    const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (code !== 0) throw new Error('Git command failed.');
    return stdout.trimEnd();
  } catch {
    // Never echo Git helper output or authenticated URLs.
    throw new Error('Git could not read the SDK. Check Git, the directory, the pinned revision and private GitHub access.');
  }
}

async function verify(pin: Pin, directory: string): Promise<void> {
  const root = await git(directory, ['rev-parse', '--show-toplevel']);
  if (!root || await realpath(root) !== await realpath(directory)) throw new Error('Supply the SDK checkout root.');
  const revision = await git(directory, ['rev-parse', '--verify', 'HEAD']);
  if (revision !== pin.revision) throw new Error(`SDK revision differs. Expected ${pin.revision}.`);
  if (await git(directory, ['status', '--porcelain=v1', '--untracked-files=normal'])) {
    throw new Error('The SDK checkout has local changes. Install a fresh copy in a new directory.');
  }
}

async function requireUnused(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw new Error('The destination already exists. Choose a new directory or run verify.');
}

/** Stage a fixed, reviewed revision beside the destination. Never pull into a working tree. */
export async function installSdk(pin: Pin, destination: string): Promise<void> {
  const target = resolve(destination);
  await requireUnused(target);
  const stage = await mkdtemp(join(dirname(target), '.zero-sdk-'));
  try {
    await git(stage, ['clone', '--quiet', '--no-checkout', '--single-branch', '--branch', 'main', '--', pin.repository, '.']);
    // A reachable object alone does not prove that the SDK landed on main.
    await git(stage, ['merge-base', '--is-ancestor', pin.revision, 'refs/remotes/origin/main']);
    await git(stage, ['checkout', '--quiet', '--detach', pin.revision]);
    await verify(pin, stage);
    await requireUnused(target);
    await rename(stage, target);
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

export async function nativeSdk(args: string[]): Promise<string> {
  const [action, requested, directory] = args;
  const language = requested === 'kotlin' ? 'android' : requested;
  if (!args.length || (args.length === 1 && (action === '--help' || action === '-h'))) return usage;
  if (action === 'list' || action === '--list') {
    if (args.length === 2 && language === '--json') return JSON.stringify(catalog, null, 2);
    if (args.length !== 1) throw new Error(usage);
    return [...Object.entries(catalog).map(([name, sdk]) =>
      `${name} ${sdk.version} · ${sdk.requires}\n  ${sdk.repository}\n  ${sdk.revision}`), '', usage].join('\n');
  }
  if (language !== 'swift' && language !== 'rust' && language !== 'android') throw new Error(usage);
  if (action === 'setup' && args.length === 2) return setup(language);
  if (!directory?.trim() || directory.startsWith('-') || args.length !== 3) throw new Error(usage);
  const pin = catalog[language];
  if (action === 'install') await installSdk(pin, directory);
  else if (action === 'verify') await verify(pin, directory);
  else throw new Error(usage);
  return `Verified ${language} ${pin.revision} in ${resolve(directory)}`;
}

export async function runNativeSdk(args: string[]): Promise<number> {
  try {
    console.log(await nativeSdk(args));
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK operation failed.');
    return 1;
  }
}

if (import.meta.main) process.exitCode = await runNativeSdk(Bun.argv.slice(2));
