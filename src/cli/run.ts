#!/usr/bin/env bun
/**
 * run.ts
 *
 * Main Zero CLI dispatcher. This file owns subcommand routing only; each
 * command keeps its own parsing, output, and domain behavior in its subsystem.
 */

import { fileURLToPath } from 'node:url';

const args = Bun.argv.slice(2);
const command = args[0];
const commandArgs = args.slice(1);

switch (command) {
  case 'build': {
    const { runZeroBuildCli } = await import('../build/run');
    process.exitCode = await runZeroBuildCli(commandArgs);
    break;
  }
  case 'add': {
    const { runZeroAddCli } = await import('../add/run');
    process.exitCode = await runZeroAddCli(commandArgs);
    break;
  }
  case 'create': {
    const { runCreateZeroCli } = await import('../create-zero/run');
    process.exitCode = await runCreateZeroCli(commandArgs);
    break;
  }
  case 'doctor':
    process.exitCode = await runBunScript('../doctor/run.ts', commandArgs);
    break;
  case 'migrate':
    process.exitCode = await runBunScript('../migrations/run.ts', commandArgs);
    break;
  case 'sdk': {
    const { runNativeSdk } = await import('../local-tools/sdk');
    process.exitCode = await runNativeSdk(commandArgs);
    break;
  }
  case 'plugins': {
    const { providerSetup } = await import('./plugins');
    try {
      console.log(providerSetup(commandArgs));
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Invalid provider setup.');
      process.exitCode = 1;
    }
    break;
  }
  case 'pdf': {
    const { runPdfCli } = await import('../pdf/run');
    process.exitCode = await runPdfCli(commandArgs);
    break;
  }
  case 'update': {
    const { runZeroUpdateCli } = await import('../update/run');
    process.exitCode = await runZeroUpdateCli(commandArgs);
    break;
  }
  case '--help':
  case '-h':
  case undefined:
    printUsage();
    process.exitCode = command ? 0 : 1;
    break;
  default:
    console.error(`Unknown Zero command: ${command}`);
    printUsage();
    process.exitCode = 1;
}

async function runBunScript(relativeScript: string, scriptArgs: string[]): Promise<number> {
  const scriptPath = fileURLToPath(new URL(relativeScript, import.meta.url));
  // Static-only options also suppress child .env loading when malformed input
  // is about to be rejected by Doctor, before its source-only branch is entered.
  const staticDoctor = relativeScript === '../doctor/run.ts'
    && ['--source-only', '--theme-foundation', '--upgrade', '--upgrade-target-root'].some(flag => scriptArgs.includes(flag));
  const child = Bun.spawn([process.execPath, ...(staticDoctor ? ['--no-env-file'] : []), scriptPath, ...scriptArgs], {
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
    env: Bun.env,
  });

  return child.exited;
}

function printUsage(): void {
  console.log('Usage: zero <command> [...args]');
  console.log('');
  console.log('Commands:');
  console.log('  add      Copy selected components/hooks into an app');
  console.log('  create   Create a new Zero app');
  console.log('  build    Build declared plugin content/assets and the existing app entry');
  console.log('  doctor   Run platform doctor');
  console.log('  migrate  Migrate the Zero system database or inspect an app schema');
  console.log('  sdk      List, configure, install or verify Swift, Rust and Kotlin Android clients');
  console.log('  plugins  List bundled providers and print setup instructions');
  console.log('  pdf      Install or inspect the PDF Chromium runtime');
  console.log('  update   Safely update Zero in an existing app');
}
