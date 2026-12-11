import type { Migration } from '../migrations/migrator';
import { CalendarError } from './error';
import { CALENDAR_SERIES_CHILD_TABLES as t } from './realm-series-children-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as native } from './realm-series-materialization-migration';
import { calendarSeriesCurrentChildHeadSql, calendarSeriesQualifiedChildViewSql } from './series-child-selection-sql';

/** New segments receive new, immutable identities. Neither a pending successor
 * nor a failed preparation removes an already published reservation. */
export const changePlans = '_calendar_series_change_plans';
export const successors = '_calendar_series_successors';
export const changeTables = Object.freeze({
  [changePlans]: {
    id: 'TEXT PRIMARY KEY NOT NULL REFERENCES calendar_series(id)', scope_id: 'TEXT NOT NULL',
    predecessor: 'TEXT NOT NULL REFERENCES calendar_series(id) CHECK(id<>predecessor)',
    cut: 'TEXT NOT NULL', review_json: 'TEXT NOT NULL CHECK(json_valid(review_json))',
    manifest: 'TEXT NOT NULL CHECK(length(manifest)=64)', accepted_ms: 'INTEGER NOT NULL',
  },
  [successors]: {
    id: 'TEXT PRIMARY KEY NOT NULL REFERENCES calendar_series(id)', scope_id: 'TEXT NOT NULL',
    successor: 'TEXT NOT NULL UNIQUE REFERENCES _calendar_series_change_plans(id)',
    cut: 'TEXT NOT NULL', switched_ms: 'INTEGER NOT NULL',
  },
});
export function installSeriesChanges(db: Parameters<Migration['up']>[0]) {
  for (const [name, schema] of Object.entries(changeTables)) {
    db.run('CREATE TABLE ' + name + ' (' + Object.entries(schema).map(([k,v]) => k + ' ' + v).join(',') + ')');
    // REPLACE can implicitly delete a conflicting row without firing a
    // DELETE trigger. Check both sides of the successor's unique identity.
    db.run(`CREATE TRIGGER ${name}_immutable_INSERT BEFORE INSERT ON ${name}
      WHEN EXISTS(SELECT 1 FROM ${name} WHERE id=NEW.id${name === successors ? ' OR successor=NEW.successor' : ''})
      BEGIN SELECT RAISE(ABORT,'Series lineage is immutable'); END`);
    for (const op of ['UPDATE','DELETE']) db.run(`CREATE TRIGGER ${name}_immutable_${op} BEFORE ${op} ON ${name}
      BEGIN SELECT RAISE(ABORT,'Series lineage is immutable'); END`);
  }
  db.run(`CREATE INDEX calendar_series_cut ON _calendar_series_children_current(view_id,status,nominal_key)`);
  db.run(`CREATE TRIGGER calendar_series_successor_parent BEFORE INSERT ON ${successors}
    WHEN NOT EXISTS(SELECT 1 FROM ${changePlans} p JOIN calendar_series s ON s.id=p.id AND s.scope_id=p.scope_id
      WHERE p.id=NEW.successor AND p.predecessor=NEW.id AND p.scope_id=NEW.scope_id AND p.cut=NEW.cut
      AND s.published_publication_id IS NOT NULL)
    BEGIN SELECT RAISE(ABORT,'Unpublished replacement'); END`);
  installSuccessorOccupancy(db);
}

/** Forward-only amendment of the six 022 reservation guards. Never execute
 * SQL obtained from the file. Both definitions come from fixed package data.
 * A pending plan is not a cut. Claims still require native reconciliation,
 * and the qualified predecessor view must keep suppressing its legacy cells. */
function installSuccessorOccupancy(db: Parameters<Migration['up']>[0]) {
  const pendingOverlap = (alias: string, from: string, until: string) => `${alias}.scope_id=NEW.scope_id AND ${alias}.resource_id=NEW.resource_id AND ${alias}.${from}>=NEW.occupied_start_ms-2851200000 AND ${alias}.${from}<NEW.occupied_end_ms AND ${alias}.${until}>NEW.occupied_start_ms`;
  const qualified = calendarSeriesQualifiedChildViewSql(t, 's');
  const selected = calendarSeriesCurrentChildHeadSql(t, 'h', 'm');
  const live = ` AND NOT EXISTS(SELECT 1 FROM ${successors} next WHERE next.id=h.series_id AND next.scope_id=h.scope_id AND h.nominal_key>=next.cut)`;
  const originals = db.query<{ sql: string }, [string, string]>(
    "SELECT sql FROM main.sqlite_schema WHERE type='trigger' AND name=? AND tbl_name=?");
  const guards = [];
  for (const table of ['_calendar_reservations','_calendar_block_reservations','_calendar_hold_reservations']) for (const operation of ['INSERT','UPDATE']) {
    const name = `${table}_series_children_${operation.toLowerCase()}`;
    const guard = (cut: string) => `CREATE TRIGGER ${name} BEFORE ${operation} ON ${table} WHEN NEW.active=1 AND (
        EXISTS(SELECT 1 FROM ${native.claims} c WHERE ${pendingOverlap('c','from_ms','until_ms')})
        OR EXISTS(SELECT 1 FROM ${t.claims} c WHERE ${pendingOverlap('c','occupied_from_ms','occupied_until_ms')})
        OR EXISTS(SELECT 1 FROM ${native.selectors} c JOIN ${native.cellSets} z ON z.id=c.cell_set_id JOIN ${native.runState} q ON q.id=z.run_id AND q.state='published' JOIN calendar_series s ON s.id=c.series_id AND s.scope_id=c.scope_id AND s.published_publication_id=c.source_publication_id JOIN ${native.workingMembers} m ON m.selector_id=c.id AND m.cell_set_id=c.cell_set_id WHERE NOT ${qualified} AND c.cell_start_ms>=NEW.occupied_start_ms-86400000 AND c.cell_start_ms<NEW.occupied_end_ms AND ${pendingOverlap('m','from_ms','until_ms')})
        OR EXISTS(SELECT 1 FROM ${t.resources} m JOIN ${t.heads} h ON h.id=m.head_id WHERE ${selected}${cut} AND m.occupies=1 AND h.status='confirmed' AND ${pendingOverlap('m','occupied_from_ms','occupied_until_ms')})) BEGIN SELECT RAISE(ABORT,'Private series reservation conflict'); END`;
    if (originals.get(name, table)?.sql !== guard('')) throw new CalendarError('CALENDAR_STATE_INVALID');
    guards.push({ name, sql: guard(live) });
  }
  for (const guard of guards) {
    db.run(`DROP TRIGGER main.${guard.name}`);
    db.run(guard.sql);
  }
}
