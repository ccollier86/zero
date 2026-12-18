import type { ServerWebSocket } from 'bun';
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { resolveAuthBehaviorConfig } from '../auth/auth-config';
import { AuthRuntime } from '../auth/auth-runtime';
import { defineAuthTables } from '../auth/auth-schema';
import { createEmailRuntime } from '../email/runtime';
import { createReactiveDB } from '../sync/reactive-db';
import { handleDefaultSyncMutation } from '../sync/sync-default-mutation-handler';
import { allowAllSyncPolicy } from '../sync/sync-policy';
import { resolveSyncSocketAccess } from '../sync/sync-socket-access';
import type { SyncSocketData } from '../sync/types';
import { migrations, Migrator } from './index';

const tables = ['_auth_social_identities', '_auth_social_flows'];
const users = `INSERT INTO users (user_id, username, email, role, status, created_at) VALUES
  ('u1', 'legacy', 'legacy@example.test', 'admin', 'active', 1),
  ('u2', 'other', 'other@example.test', 'user', 'active', 1)`;

function registry(database: Database, version: string) {
  return new Migrator({
    database, dbPath: ':memory:', createBackups: false, log: () => undefined,
    migrations: migrations.filter(entry => entry.version <= version),
  });
}

test('056 preserves existing accounts and credentials, never infers links, and enforces both identity keys', () => {
  const db = new Database(':memory:');
  const previous = registry(db, '055');
  const current = registry(db, '056');
  try {
    db.exec('PRAGMA foreign_keys = ON');
    previous.run();
    db.run(users);
    db.run("INSERT INTO _refresh_tokens (token_id,user_id,token_hash,expires_at,created_at) VALUES ('t','u1','hash',3600000,1)");
    const before = db.query('SELECT * FROM users ORDER BY user_id').all();
    const tokens = db.query('SELECT * FROM _refresh_tokens').all();
    expect(current.run()).toEqual(['056']);
    expect(current.run()).toEqual([]);
    expect(db.query('SELECT * FROM users ORDER BY user_id').all()).toEqual(before);
    expect(db.query('SELECT * FROM _refresh_tokens').all()).toEqual(tokens);
    for (const table of tables) expect(db.query('SELECT * FROM ' + table).all()).toEqual([]);
    expect(() => previous.run()).toThrow('unknown applied migration 056');

    const bind = db.query('INSERT INTO _auth_social_identities VALUES (?, ?, ?, 1)');
    bind.run('google', '123', 'u2');
    bind.run('github', '123', 'u2');
    expect(() => bind.run('google', '123', 'u1')).toThrow('UNIQUE');
    expect(() => bind.run('google', '456', 'u2')).toThrow('UNIQUE');
    expect(() => bind.run('github', '456', 'gone')).toThrow('FOREIGN KEY');
    expect(() => bind.run('github', '', 'u1')).toThrow('CHECK');
    db.run("DELETE FROM users WHERE user_id = 'u2'");
    expect(db.query('SELECT * FROM _auth_social_identities').all()).toEqual([]);
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    current.dispose();
    previous.dispose();
    db.close();
  }
});

test('056 rejects incompatible private objects atomically and leaves the migration pending', () => {
  const db = new Database(':memory:');
  const migrator = registry(db, '056');
  try {
    migrator.run('055');
    db.exec('CREATE TABLE _auth_social_flows (id TEXT)');
    expect(() => migrator.run()).toThrow('schema is incompatible');
    expect(db.query("SELECT 1 FROM _migrations WHERE version = '056'").get()).toBeNull();
    expect(db.query("SELECT 1 FROM sqlite_master WHERE name = '_auth_social_identities'").get()).toBeNull();
  } finally {
    migrator.dispose();
    db.close();
  }
});

test('managed migrate:false skips disabled social sign-in and requires a complete schema when enabled', async () => {
  const db = createReactiveDB({ mode: 'memory' });
  const credentials = { google: { clientId: 'example', clientSecret: 'synthetic' } };
  const runtime = (enabled: boolean, socialSchemaInstallAllowed: boolean) => new AuthRuntime(
    { db, socialSchemaInstallAllowed },
    resolveAuthBehaviorConfig({ social: enabled ? credentials : false }),
    { getEmailRuntime: () => createEmailRuntime(false, {}), getPlatformTokenService: () => null },
  );
  const exercise = async (enabled: boolean, install: boolean) => {
    const instance = runtime(enabled, install);
    try { await instance.start(); } finally { await instance.stop(); }
  };
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name GLOB '_auth_social_*'").get();
  try {
    await exercise(false, false);
    expect(count()).toEqual({ n: 0 });
    await expect(exercise(true, false)).rejects.toThrow('SYSTEM migration 056');
    expect(count()).toEqual({ n: 0 });
    await exercise(true, true);
    expect(count()).toEqual({ n: 2 });
    await exercise(true, false);
    db.exec('DROP INDEX idx_auth_social_flow_expiry');
    await expect(exercise(true, false)).rejects.toThrow('SYSTEM migration 056');
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_auth_social_flow_expiry'").get()).toBeNull();
  } finally {
    db.dispose();
  }
});

test('standalone Guardian keeps active flows across initialization and excludes both tables from public Sync', async () => {
  const db = createReactiveDB({ mode: 'memory' });
  try {
    db.exec('PRAGMA foreign_keys = OFF');
    defineAuthTables(db);
    db.exec(users);
    db.exec("INSERT INTO _auth_social_identities VALUES ('google', '123', 'u1', 1)");
    const insert = db.prepare("INSERT INTO _auth_social_flows VALUES (?, 'google', 'state-hash', ?, 'sealed', 1000, 1)");
    insert.run('browser-hash', 'pending');
    expect(() => insert.run('browser-hash', 'pending')).toThrow('UNIQUE');
    expect(() => insert.run('other-hash', 'invalid')).toThrow('CHECK');
    defineAuthTables(db);
    const claim = db.prepare("UPDATE _auth_social_flows SET phase = 'claimed' WHERE id = ? AND phase = 'pending'");
    expect(claim.run('browser-hash').changes).toBe(1);
    expect(claim.run('browser-hash').changes).toBe(0);
    db.exec("UPDATE _auth_social_flows SET phase = 'ready'");
    db.exec("UPDATE _auth_social_flows SET phase = 'signup'");
    expect(db.prepare('PRAGMA index_info(idx_auth_social_flow_expiry)').all()).toEqual([
      expect.objectContaining({ name: 'expires_at' }),
    ]);
    const context = { db, policy: allowAllSyncPolicy };
    const access = await resolveSyncSocketAccess({ ...context, additionalTables: tables }, null);
    expect(access.allowedTables.has('users')).toBe(true);
    const replies: unknown[] = [];
    const socket = {
      data: { allowedTables: access.allowedTables },
      send(payload: string) { replies.push(JSON.parse(payload)); return payload.length; },
    } as unknown as ServerWebSocket<SyncSocketData>;
    for (const table of tables) {
      expect(db.hasTable(table)).toBe(false);
      expect(access.allowedTables.has(table)).toBe(false);
      await handleDefaultSyncMutation(socket, {
        type: 'sync.mutate', ref: table, op: 'DELETE', table, rowId: 'browser-hash',
      }, context);
      expect(replies.pop()).toMatchObject({ type: 'sync.ack', ok: false, error: 'Unknown table: ' + table });
      expect(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get()).toEqual({ n: 1 });
    }
    db.exec("DELETE FROM users WHERE user_id = 'u1'");
    expect(db.prepare('SELECT * FROM _auth_social_identities').all()).toEqual([]);
  } finally {
    db.dispose();
  }
});
