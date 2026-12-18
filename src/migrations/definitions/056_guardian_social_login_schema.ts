/** Immutable SYSTEM schema shared by migration 056 and standalone Guardian startup. */
import type { ReactiveDB } from '../../sync/reactive-db';

const objects = [
  {
    name: '_auth_social_identities',
    sql: `CREATE TABLE IF NOT EXISTS _auth_social_identities (
      provider TEXT NOT NULL CHECK (provider IN ('google', 'github')),
      subject TEXT NOT NULL CHECK (length(subject) > 0),
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (provider, subject),
      UNIQUE (user_id, provider)
    )`,
  },
  {
    name: '_auth_social_flows',
    sql: `CREATE TABLE IF NOT EXISTS _auth_social_flows (
      id TEXT PRIMARY KEY NOT NULL,
      provider TEXT NOT NULL CHECK (provider IN ('google', 'github')),
      state_hash TEXT NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('pending', 'claimed', 'ready', 'signup')),
      payload TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`,
  },
  {
    name: 'idx_auth_social_flow_expiry',
    sql: 'CREATE INDEX IF NOT EXISTS idx_auth_social_flow_expiry ON _auth_social_flows(expires_at)',
  },
  // Standalone connections can run without foreign-key enforcement. A rolled
  // back registration or deleted account must still release its bindings.
  {
    name: 'auth_social_user_deleted',
    sql: `CREATE TRIGGER IF NOT EXISTS auth_social_user_deleted AFTER DELETE ON users
      BEGIN
        DELETE FROM _auth_social_identities WHERE user_id = OLD.user_id;
      END`,
  },
] as const;

function normalized(sql: string): string {
  return sql.replace(/\bIF\s+NOT\s+EXISTS\s+/gi, '').replace(/\s+/g, ' ').trim();
}

/** Refuse colliding tables that would silently omit identity uniqueness or flow constraints. */
export function defineGuardianSocialLogin(
  db: Pick<ReactiveDB, 'prepare' | 'exec'>,
  mode: 'install' | 'require' = 'install',
): void {
  const lookup = db.prepare('SELECT sql FROM sqlite_master WHERE name = ? COLLATE NOCASE');
  for (const { name, sql } of objects) {
    const actual = lookup.get(name) as { sql: string | null } | null;
    if (!actual) {
      if (mode === 'require') throw new Error('Guardian social sign-in requires SYSTEM migration 056');
      db.exec(sql);
    } else if (!actual.sql || normalized(actual.sql) !== normalized(sql)) {
      throw new Error('Guardian social sign-in SYSTEM schema is incompatible');
    }
  }
}
