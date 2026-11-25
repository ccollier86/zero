/** Actual populated 024→025 DDL and native receipt guards in SQLite MEMORY.
 * The deliberately raw prefix below is always rolled back. */
import { expect, test } from 'bun:test';
import { Migrator } from '../migrations/migrator';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_FORWARD_APPEND_TABLES as a, migrateCalendarSeriesForwardAppend } from './realm-series-forward-append-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { calendarSeriesAdoptedEditRealm as realm } from './series-adopted-edit-realm';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { insertMaterializationRow as insert, type MaterializationRow } from './test-support/series-materialization-fixture';
import { seriesMaterializationWriterFixture as fixture } from './test-support/series-materialization-writer-fixture';
import { calendarHash as h, calendarJson } from './validation';

test('025 preserves installed DDL, exempts zero-exception legacy beginnings and closes unwitnessed exception horizons', () => {
  const f = fixture({ count: 3, windowUntil: '2030-01-02' }, { realm, install(database) {
    const m = new Migrator({ database, dbPath: ':memory:', createBackups: false, log() {}, migrations: realm.migrations, migrationTableStages: realm.migrationTableStages });
    try { expect(m.run('024')).toEqual(['022','023','024']); } finally { m.dispose(); }
  } });
  try {
    f.begin(); let cursor = f.projection, complete = false;
    for (let step = 0; step < 100; step++) {
      const next = f.stage(cursor, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT).step; cursor = next.cursor;
      if (next.progress.checkpoint.phase === 'complete') { complete = true; break; }
    }
    expect(complete).toBe(true); f.prepare(); f.publish(); f.cleanup();
    const row = (sql: string) => f.db.query<MaterializationRow, []>(sql).get()!;
    const attempt = (exceptionRevision: number) => {
      const previous = row(`SELECT * FROM ${n.runs}`), view = row(`SELECT * FROM ${c.views}`), progress = row(`SELECT * FROM ${n.progress}`);
      const runId = 'unwitnessed-horizon', receiptId = h(['synthetic-receipt', runId]), batchId = h(['calendar-series-child-native-batch-v1', receiptId]);
      const nextDate = '2030-01-03', now = Date.now(), from = Date.parse(String(previous.nominal_until) + 'T00:00:00.000Z'), until = Date.parse(nextDate + 'T00:00:00.000Z');
      const logicalKey = h('synthetic-begin'), digest = h('synthetic-candidate'), projection = h('synthetic-projection');
      const stopped = new Error('accepted prefix must roll back');
      try { f.db.transaction(() => {
        insert(f.db,n.runs,{...previous,id:runId,initial_receipt_id:receiptId,kind:'horizon',source_preparation_id:null,base_source_publication_id:previous.source_publication_id,
          source_binding_json:calendarJson({...JSON.parse(String(previous.source_binding_json)),exceptionRevision}),initial_progress_digest:progress.after_digest,
          nominal_from:previous.nominal_until,nominal_until:nextDate,window_from_ms:from,window_until_ms:until,created_ms:now,expires_ms:now+60000});
        const counts = { candidate_count:0,resource_count:0,claim_count:0,cell_count:0,member_count:0,selector_count:0,working_member_count:0 };
        insert(f.db,n.runState,{ id:runId,scope_id:previous.scope_id,revision:1,state:'preparing',phase:'pending',progress_id:null,last_receipt_id:receiptId,
          projection_cursor_json:'{}',projection_complete:0,...counts,receipt_base_json:calendarJson(counts),candidate_root:h('candidate'),projection_root:h('projection'),cell_root:h('cell'),publication_id:null,updated_ms:now });
        f.db.run(`UPDATE ${c.views} SET revision=revision+1,receipt_base_json=?,last_batch_id=? WHERE id=?`,
          [calendarJson({child_count:view.child_count,resource_count:view.resource_count,directory_count:view.directory_count}),batchId,view.id!]);
        insert(f.db,c.batches,{id:batchId,scope_id:view.scope_id,series_id:view.series_id,view_id:view.id,run_id:runId,change_id:null,origin_kind:'native21',origin21_receipt_id:receiptId,
          phase:'begin',logical_key:logicalKey,before_revision:view.revision,after_revision:Number(view.revision)+1,row_count:0,child_delta:0,resource_delta:0,directory_delta:0,
          input_digest:digest,child_root:view.child_root,resource_root:view.resource_root,accepted_ms:now});
        insert(f.db,n.receipts,{id:receiptId,scope_id:previous.scope_id,run_id:runId,phase:'batch',logical_key:logicalKey,revision:1,candidate_digest:digest,
          before_digest:progress.after_digest,after_digest:progress.after_digest,policy_digest:previous.policy_generation,
          projection_before_digest:projection,projection_after_digest:projection,row_count:0,candidate_delta:0,resource_delta:0,claim_delta:0,cell_delta:0,member_delta:0,selector_delta:0,working_member_delta:0,accepted_ms:now});
        throw stopped;
      })(); } catch (error) { if (error !== stopped) throw error; }
    };
    expect(() => attempt(1)).not.toThrow(); // Existing guards alone did not close that domain.
    const schema = () => f.db.query<{type:string;name:string;sql:string|null}, []>('SELECT type,name,sql FROM main.sqlite_schema ORDER BY type,name').all();
    const name = (row: { type: string; name: string }) => `${row.type}:${row.name}`;
    const priorDDL = schema(), priorNames = new Set(priorDDL.map(name));
    const retainedLedger = f.db.query('SELECT * FROM _migrations ORDER BY version').all();
    migrateCalendarSeriesForwardAppend(f.db);
    expect(schema().filter(item => priorNames.has(name(item)))).toEqual(priorDDL);
    expect(f.db.query('SELECT * FROM _migrations ORDER BY version').all()).toEqual(retainedLedger);
    expect(f.db.query(`SELECT * FROM ${a.state}`).all()).toEqual([{id:'application',version:25}]);
    expect(f.db.query(`SELECT * FROM ${a.witnesses}`).all()).toEqual([]);
    const after = f.db.serialize();
    expect(() => attempt(0)).not.toThrow();
    expect(() => attempt(1)).toThrow('Private forward append receipt is inconsistent');
    expect(() => f.db.run(`DELETE FROM ${a.state}`)).toThrow('Private forward append marker is immutable');
    expect(f.db.serialize()).toEqual(after);
    expect(f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { f.close(); }
}, 30_000);
