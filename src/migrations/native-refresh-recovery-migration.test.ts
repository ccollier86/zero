import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { migrations } from './index';
import { Migrator } from './migrator';

test('migration 052 preserves legacy credentials and an older registry fails closed', () => {
  const db = new Database(':memory:');
  const config = { database: db, dbPath: ':memory:', createBackups: false, log: () => undefined };
  const current = new Migrator({ ...config, migrations });
  const previous = new Migrator({ ...config, migrations: migrations.filter(entry => entry.version !== '052') });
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
  } finally {
    previous.dispose();
    current.dispose();
    db.close();
  }
});
