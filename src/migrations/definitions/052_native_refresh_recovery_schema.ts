/** Private data for installation-bound refresh. Historical auth SQL stays frozen. */
export function defineNativeRefreshRecoveryTables(exec: (statement: string) => void): void {
  exec(`CREATE TABLE IF NOT EXISTS _auth_native_refresh_keys (
    token_id TEXT PRIMARY KEY NOT NULL REFERENCES _auth_native_sessions(token_id) ON DELETE CASCADE,
    thumbprint TEXT NOT NULL,
    spent_attempt_hash TEXT
  )`);
  exec(`CREATE TABLE IF NOT EXISTS _auth_native_refresh_receipts (
    predecessor_id TEXT PRIMARY KEY NOT NULL REFERENCES _auth_native_sessions(token_id) ON DELETE CASCADE,
    successor_id TEXT UNIQUE NOT NULL REFERENCES _auth_native_sessions(token_id) ON DELETE CASCADE,
    ciphertext TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`);
  exec('CREATE INDEX IF NOT EXISTS idx_native_refresh_receipts_expiry ON _auth_native_refresh_receipts(expires_at)');
  exec(`CREATE TABLE IF NOT EXISTS _auth_native_refresh_proofs (
    proof_hash TEXT PRIMARY KEY NOT NULL,
    expires_at INTEGER NOT NULL
  )`);
  exec('CREATE INDEX IF NOT EXISTS idx_native_refresh_proofs_expiry ON _auth_native_refresh_proofs(expires_at)');
  exec(`CREATE TRIGGER IF NOT EXISTS native_refresh_discard_inactive_receipt
    AFTER UPDATE OF consumed_at, revoked_at ON _auth_native_sessions
    WHEN NEW.consumed_at IS NOT NULL OR NEW.revoked_at IS NOT NULL
    BEGIN
      DELETE FROM _auth_native_refresh_receipts
        WHERE successor_id = NEW.token_id
          OR (NEW.revoked_at IS NOT NULL AND predecessor_id = NEW.token_id);
    END`);
  exec(`CREATE TRIGGER IF NOT EXISTS native_refresh_discard_deleted_session
    AFTER DELETE ON _auth_native_sessions
    BEGIN
      DELETE FROM _auth_native_refresh_receipts
        WHERE successor_id = OLD.token_id OR predecessor_id = OLD.token_id;
      DELETE FROM _auth_native_refresh_keys WHERE token_id = OLD.token_id;
    END`);
}
