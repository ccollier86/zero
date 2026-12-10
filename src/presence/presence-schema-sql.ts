/** Fixed runtime admission snapshots. Keep this module independent of the
 * realm/runtime graph: cold database actors must inspect schema during bind. */
export const PRESENCE_PROJECTION_BINDING_SQL = `CREATE TABLE IF NOT EXISTS _guardian_presence_projection_binding (
  target_key TEXT PRIMARY KEY, installation_id TEXT NOT NULL, target_id TEXT NOT NULL,
  scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, owner_epoch INTEGER NOT NULL,
  publication_revision INTEGER NOT NULL, fingerprint TEXT NOT NULL, ready INTEGER NOT NULL
)`;

/** SQL clients join this view, not an unfenced persisted status string. */
export const PRESENCE_CURRENT_VIEW_SQL = `CREATE VIEW IF NOT EXISTS guardian_presence_current AS
  SELECT p.id,p.scope_kind,p.scope_id,p.user_id,
    CASE WHEN b.ready=1 AND o.retired=0 AND p.owner_epoch=o.owner_epoch AND o.fresh_until>unixepoch('subsec')*1000
      THEN p.status_key ELSE 'offline' END AS status_key,
    CASE WHEN b.ready=1 AND o.retired=0 AND p.owner_epoch=o.owner_epoch AND o.fresh_until>unixepoch('subsec')*1000
      THEN p.connected ELSE 0 END AS connected,
    p.revision,p.owner_epoch,p.updated_at,coalesce(o.fresh_until,0) AS fresh_until,
    CASE WHEN b.ready=1 AND o.retired=0 AND p.owner_epoch=o.owner_epoch AND o.fresh_until>unixepoch('subsec')*1000
      THEN 0 ELSE 1 END AS stale
  FROM guardian_presence p LEFT JOIN _guardian_presence_projection_binding b
    ON b.scope_kind=p.scope_kind AND b.scope_id=p.scope_id
    LEFT JOIN guardian_presence_owner o ON o.owner_key=b.target_key`;

export const PRESENCE_SYSTEM_SCHEMA_OBJECTS = Object.freeze([
  { name: 'guardian_presence', type: 'table', sql: `CREATE TABLE IF NOT EXISTS guardian_presence (
    id TEXT PRIMARY KEY, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, user_id TEXT NOT NULL,
    status_key TEXT NOT NULL, connected INTEGER NOT NULL, revision INTEGER NOT NULL,
    owner_epoch INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )` },
  { name: 'idx_guardian_presence_scope_user', type: 'index', sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_guardian_presence_scope_user ON guardian_presence(scope_kind,scope_id,user_id)' },
  { name: 'guardian_presence_owner', type: 'table', sql: `CREATE TABLE IF NOT EXISTS guardian_presence_owner (
    owner_key TEXT PRIMARY KEY, owner_epoch INTEGER NOT NULL, fresh_until INTEGER NOT NULL, retired INTEGER NOT NULL
  )` },
  { name: '_guardian_presence_authority', type: 'table', sql: `CREATE TABLE IF NOT EXISTS _guardian_presence_authority (
    owner_key TEXT PRIMARY KEY CHECK(owner_key='primary'), installation_id TEXT NOT NULL,
    owner_id TEXT NOT NULL, owner_epoch INTEGER NOT NULL CHECK(owner_epoch>0),
    lease_until INTEGER NOT NULL CHECK(lease_until>=0), next_revision INTEGER NOT NULL CHECK(next_revision>0)
  )` },
  { name: '_guardian_presence_intents', type: 'table', sql: `CREATE TABLE IF NOT EXISTS _guardian_presence_intents (
    scope_kind TEXT NOT NULL CHECK(scope_kind IN ('application','tenant')), scope_id TEXT NOT NULL,
    user_id TEXT NOT NULL, status_key TEXT NOT NULL, expires_at INTEGER,
    revision INTEGER NOT NULL CHECK(revision>0), updated_at INTEGER NOT NULL,
    PRIMARY KEY(scope_kind,scope_id,user_id), FOREIGN KEY(user_id) REFERENCES users(user_id)
  )` },
  { name: '_guardian_presence_outbox', type: 'table', sql: `CREATE TABLE IF NOT EXISTS _guardian_presence_outbox (
    event_id TEXT PRIMARY KEY, scope_kind TEXT NOT NULL CHECK(scope_kind IN ('application','tenant')),
    scope_id TEXT NOT NULL, owner_epoch INTEGER NOT NULL, publication_revision INTEGER NOT NULL,
    payload_json TEXT NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0, last_error TEXT,
    UNIQUE(scope_kind,scope_id,owner_epoch,publication_revision)
  )` },
  { name: 'idx_guardian_presence_outbox_retry', type: 'index', sql: 'CREATE INDEX IF NOT EXISTS idx_guardian_presence_outbox_retry ON _guardian_presence_outbox(retry_at,publication_revision)' },
]);

/** SQLite drops IF NOT EXISTS and preserves caller formatting; normalize only those harmless differences. */
export function normalizePresenceSchemaSql(sql: string): string {
  return sql.replace(/\bIF\s+NOT\s+EXISTS\s+/gi, '').replace(/\s+/g, ' ').trim();
}
