import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { migrations } from './index';
import { Migrator } from './migrator';

test('migration 052 preserves legacy credentials and an older registry fails closed', () => {
  const db = new Database(':memory:');
  const config = { database: db, dbPath: ':memory:', createBackups: false, log: () => undefined };
  const current = new Migrator({ ...config, migrations: migrations.filter(entry => entry.version <= '052') });
  const previous = new Migrator({ ...config, migrations: migrations.filter(entry => entry.version < '052') });
  try {
    previous.run();
    db.run(`INSERT INTO users (user_id, username, email, role, status, created_at)
        VALUES ('legacy-user', 'legacy-user', 'legacy@example.test', 'user', 'active', 1)`);
    db.run(`INSERT INTO _auth_native_sessions
      (token_id, family_id, user_id, client_id, token_hash, scope, auth_generation, expires_at, created_at)
      VALUES ('legacy-token', 'legacy-family', 'legacy-user', 'legacy', 'legacy-hash', 'openid', 0, 3600000, 1)`);
    const before = db.query('SELECT * FROM _auth_native_sessions').all();
    expect(current.run()).toEqual(['052']);
    expect(db.query('SELECT * FROM _auth_native_sessions').all()).toEqual(before);
    expect(db.query('SELECT * FROM _auth_native_refresh_receipts').all()).toEqual([]);
    expect(() => previous.run()).toThrow('unknown applied migration 052');
    const candidate = new Migrator({ ...config, migrations: migrations.filter(entry => entry.version <= '053') });
    try {
      db.run(`INSERT INTO _refresh_tokens (token_id,user_id,token_hash,expires_at,created_at)
        VALUES ('web','legacy-user','synthetic-hash',3600000,1)`);
      const webBefore = db.query('SELECT * FROM _refresh_tokens').all();
      expect(candidate.run()).toEqual(['053']);
      expect(candidate.run()).toEqual([]);
      expect(db.query('SELECT * FROM _refresh_tokens').all()).toEqual(webBefore);
      expect(db.query('SELECT * FROM _auth_web_lineage').all()).toEqual([]);
      expect(db.query('SELECT * FROM _auth_native_sessions').all()).toEqual(before);
      expect(() => current.run()).toThrow('unknown applied migration 053');
      db.run(`INSERT INTO _auth_native_refresh_keys (token_id, thumbprint)
          VALUES ('legacy-token', 'synthetic-thumbprint')`);
      const boundBefore = db.query('SELECT * FROM _auth_native_refresh_keys').all();
      const latest = new Migrator({ ...config, migrations: migrations.filter(entry => entry.version <= '054') });
      try {
        expect(latest.run()).toEqual(['054']);
        expect(latest.run()).toEqual([]);
        expect(db.query('SELECT * FROM _auth_native_sessions').all()).toEqual(before);
        expect(db.query('SELECT * FROM _auth_native_refresh_keys').all()).toEqual(boundBefore);
        expect(db.query('SELECT * FROM _auth_native_refresh_pending').all()).toEqual([]);
        expect(() => candidate.run()).toThrow('unknown applied migration 054');
      } finally {
        latest.dispose();
      }
    } finally {
      candidate.dispose();
    }
  } finally {
    previous.dispose();
    current.dispose();
    db.close();
  }
});
