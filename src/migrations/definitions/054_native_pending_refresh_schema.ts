/** Preserve one negotiated, unacknowledged rotation per live family without retaining credentials. */
export function defineNativePendingRefresh(exec: (statement: string) => void): void {
  exec(`CREATE TABLE IF NOT EXISTS _auth_native_refresh_pending (
    family_id TEXT PRIMARY KEY NOT NULL,
    predecessor_id TEXT UNIQUE NOT NULL REFERENCES _auth_native_sessions(token_id) ON DELETE CASCADE,
    successor_id TEXT UNIQUE NOT NULL REFERENCES _auth_native_sessions(token_id) ON DELETE CASCADE,
    recover_after INTEGER NOT NULL
  )`);
  // Also retire the record in direct runtimes that have foreign keys disabled.
  exec(`CREATE TRIGGER IF NOT EXISTS native_pending_refresh_inactive
    AFTER UPDATE OF consumed_at, revoked_at ON _auth_native_sessions
    WHEN NEW.consumed_at IS NOT NULL OR NEW.revoked_at IS NOT NULL
    BEGIN
      DELETE FROM _auth_native_refresh_pending
        WHERE family_id = NEW.family_id AND (successor_id = NEW.token_id OR NEW.revoked_at IS NOT NULL);
    END`);
  exec(`CREATE TRIGGER IF NOT EXISTS native_pending_refresh_deleted
    AFTER DELETE ON _auth_native_sessions
    BEGIN
      DELETE FROM _auth_native_refresh_pending
        WHERE family_id = OLD.family_id AND (successor_id = OLD.token_id OR predecessor_id = OLD.token_id);
    END`);
}
