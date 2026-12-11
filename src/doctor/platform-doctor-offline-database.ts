/** Offline inspection only: a plain SQLITE_OPEN_READONLY may still create WAL
 * companions or rewrite shared memory. Never ignore a live WAL or a recovery
 * journal via immutable=1. Refuse changes while observing this single file. */
import { constants, Database } from 'bun:sqlite';
import { lstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDatabaseFileIdentityGuard, type DatabaseFileIdentityProof } from '../databases/database-file-identity';

function snapshot(file: string): string {
  return ['', '-wal', '-journal', '-shm'].map(suffix => {
    const stat = lstatSync(file + suffix, { bigint: true, throwIfNoEntry: false });
    if (!stat && suffix) return '';
    if (!stat?.isFile() || stat.nlink !== 1n || (suffix === '-wal' || suffix === '-journal') && stat.size !== 0n) {
      throw new Error('Doctor requires an offline checkpointed database.');
    }
    return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':');
  }).join('/');
}

/** Retain the physical file guard around open, the entire read and close.
 * No locks, WAL recovery, writable ledger, actor, or authority acquisition. */
export function inspectOfflineDoctorDatabase<T>(file: string, read: (db: Database, proof: DatabaseFileIdentityProof) => T): T {
  const guard = openDatabaseFileIdentityGuard(file, { access: 'read' });
  try {
    const before = snapshot(file);
    const db = new Database(pathToFileURL(file).href + '?mode=ro&immutable=1',
      constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI);
    let result: T;
    try {
      guard.assertCurrent();
      db.run('PRAGMA query_only=ON');
      db.run('PRAGMA temp_store=MEMORY');
      result = db.transaction(() => read(db, guard.proof)).deferred();
    } finally { db.close(true); }
    guard.assertCurrent();
    if (before !== snapshot(file)) throw new Error('Doctor database changed during inspection.');
    return result;
  } finally { guard.release(); }
}
