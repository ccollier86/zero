/** Bounded, installation-scoped recovery of an unacknowledged native rotation. */
import type { Statement } from 'bun:sqlite';
import type { ReactiveDB } from '../../sync/reactive-db';
import type { NativeSessionRecord } from './native-auth-records';

/** Signed JWT identifiers from v2 rotations refer to the precise issuing refresh row. */
export const PENDING_NATIVE_ACCESS_PREFIX = 'zr2:';

export class NativePendingRefreshStore {
  private readonly remember: Statement;
  private readonly pending: Statement;
  private readonly acknowledgeStatement: Statement;
  private readonly accessState: Statement;
  private readonly discard: Statement;
  private readonly relink: Statement;

  /** Prepare indexed statements once per Guardian database. */
  constructor(private readonly db: ReactiveDB) {
    this.remember = db.prepare(`INSERT INTO _auth_native_refresh_pending
      (family_id, predecessor_id, successor_id, recover_after) VALUES (?, ?, ?, ?)`);
    this.pending = db.prepare(`SELECT 1 FROM _auth_native_refresh_pending
      WHERE family_id = ? AND predecessor_id = ? AND successor_id = ? AND recover_after <= ?`);
    this.acknowledgeStatement = db.prepare('DELETE FROM _auth_native_refresh_pending WHERE successor_id = ?');
    this.accessState = db.prepare(`SELECT p.successor_id AS pending
      FROM _auth_native_sessions s LEFT JOIN _auth_native_refresh_pending p ON p.successor_id = s.token_id
      WHERE s.token_id = ? AND s.family_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?`);
    this.discard = db.prepare(`DELETE FROM _auth_native_sessions
      WHERE token_id = ? AND family_id = ? AND consumed_at IS NULL AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM _auth_native_refresh_pending WHERE successor_id = ?) RETURNING token_id`);
    this.relink = db.prepare(`UPDATE _auth_native_sessions SET replaced_by = ?
      WHERE token_id = ? AND replaced_by = ? AND consumed_at IS NOT NULL AND revoked_at IS NULL RETURNING token_id`);
  }

  /** Call only inside the same transaction that installs the negotiated successor. */
  record(current: NativeSessionRecord, successorId: string, recoverAfter: number): void {
    this.remember.run(current.familyId, current.tokenId, successorId, recoverAfter);
  }

  /** Require a positive pending record, even if receipt cleanup already ran. */
  eligible(current: NativeSessionRecord, successorId: string, now: number): boolean {
    return Boolean(this.pending.get(current.familyId, current.tokenId, successorId, now));
  }

  /** First use of the successor retires permission to replace it. */
  acknowledge(successorId: string): void {
    this.acknowledgeStatement.run(successorId);
  }

  /** Return false for an invalidated orphan, true for an acknowledged row or null for first use. */
  checkAccess(tokenId: string, familyId: string, now: number): boolean | null {
    const row = this.accessState.get(tokenId, familyId, now) as { pending: string | null } | null;
    if (!row) return false;
    return row.pending === null ? true : null;
  }

  /** Re-read under admitted write ownership. Never admit access after an intervening replacement. */
  acceptAccess(tokenId: string, familyId: string, now: number): boolean {
    return this.db.transaction(() => {
      const state = this.checkAccess(tokenId, familyId, now);
      if (state !== null) return state;
      this.acknowledge(tokenId);
      return true;
    });
  }

  /** Invalidate the unobserved orphan and replace only this edge, without adding a generation. */
  replace(current: NativeSessionRecord, orphanId: string, successorId: string): void {
    if (!this.discard.get(orphanId, current.familyId, orphanId)
      || !this.relink.get(successorId, current.tokenId, orphanId)) {
      throw new Error('Native pending refresh changed during recovery.');
    }
  }
}
