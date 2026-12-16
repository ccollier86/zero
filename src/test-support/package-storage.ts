/** Package tests share the managed Mac volume or the runner's configured scratch and cache. */
import { tmpdir } from 'node:os';

const managedMac = process.platform === 'darwin';
export const packageScratch = managedMac ? '/Volumes/code-bank/tmp/scratch/zero-platform' : tmpdir();
export const packageCache = managedMac
  ? '/Volumes/code-bank/caches/bun/install-cache' : process.env.BUN_INSTALL_CACHE_DIR;
