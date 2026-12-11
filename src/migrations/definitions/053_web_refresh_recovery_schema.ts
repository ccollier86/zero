/** SYSTEM only. No guessed links or rewrites of already-issued credentials. */
export function defineWebRefreshRecovery(exec: (sql: string) => void): void {
  // A stable parent needs no additional rows until the first scope replacement.
  exec(`CREATE TABLE IF NOT EXISTS _auth_web_lineage (
    session_id TEXT PRIMARY KEY NOT NULL REFERENCES _auth_sessions(session_id) ON DELETE CASCADE,
    family_id TEXT NOT NULL,
    is_head INTEGER NOT NULL CHECK(is_head IN (0, 1))
  )`);
  exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_web_family_head ON _auth_web_lineage(family_id) WHERE is_head = 1');
  exec(`CREATE TABLE IF NOT EXISTS _auth_web_replay_decisions (
    token_id TEXT PRIMARY KEY NOT NULL REFERENCES _refresh_tokens(token_id) ON DELETE CASCADE,
    decided_at INTEGER NOT NULL
  )`);
  exec(`CREATE TABLE IF NOT EXISTS _auth_web_refresh_receipts (
    predecessor_id TEXT PRIMARY KEY NOT NULL REFERENCES _refresh_tokens(token_id) ON DELETE CASCADE,
    successor_id TEXT UNIQUE NOT NULL REFERENCES _refresh_tokens(token_id) ON DELETE CASCADE,
    binding TEXT NOT NULL,
    auth_generation INTEGER NOT NULL,
    session_generation INTEGER NOT NULL,
    ciphertext TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`);
  exec('CREATE INDEX IF NOT EXISTS idx_web_receipt_expiry ON _auth_web_refresh_receipts(expires_at)');
  exec(`CREATE TABLE IF NOT EXISTS _auth_web_refresh_proofs (
    proof_hash TEXT PRIMARY KEY NOT NULL, expires_at INTEGER NOT NULL
  )`);
  exec('CREATE INDEX IF NOT EXISTS idx_web_proof_expiry ON _auth_web_refresh_proofs(expires_at)');
  exec('CREATE INDEX IF NOT EXISTS idx_web_live_refresh ON _refresh_tokens(session_id) WHERE revoked_at IS NULL');
  exec('CREATE INDEX IF NOT EXISTS idx_web_refresh_expiry ON _refresh_tokens(expires_at)');
  exec('CREATE INDEX IF NOT EXISTS idx_web_session_expiry ON _auth_sessions(expires_at)');
}
