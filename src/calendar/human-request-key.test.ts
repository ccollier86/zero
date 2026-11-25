/** Native MEMORY only. No paths, files, processes, application config or providers. */
import { expect, test } from 'bun:test';
import { createReactiveDB } from '../sync/reactive-db';
import { createDatabaseWriteCommandSession } from '../databases/database-write-command-capability';
import { CALENDAR_HUMAN_RECEIPT_FAMILIES, calendarHumanRequestId, readCalendarHumanKeyClaim } from './human-request-key';
import { calendarOperatorRequestId } from './integration-operator-request-model';
import { calendarHash } from './validation';
import { calendarActor, calendarIntent } from './realm-model';

const scopeId = 'tenant:synthetic-calendar', principal = 'user:synthetic-user', requestId = 'synthetic-request';
const columns = { id: 'TEXT PRIMARY KEY', scope_id: 'TEXT NOT NULL', principal: 'TEXT NOT NULL', request_id: 'TEXT NOT NULL', digest: 'TEXT NOT NULL' };
function fixture(tables: readonly string[] = CALENDAR_HUMAN_RECEIPT_FAMILIES.map(row => row.table)) {
  const db = createReactiveDB({ mode: 'memory' });
  try {
    db.getRawDatabase().run('PRAGMA temp_store=MEMORY');
    for (const name of tables) db.defineTable(name, columns);
  }
  catch (error) { db.dispose(); throw error; }
  return db;
}
function input(id = calendarHumanRequestId(scopeId, principal, requestId)) {
  return { id, scope_id: scopeId, principal, request_id: requestId, digest: 'synthetic-digest' };
}

for (const family of CALENDAR_HUMAN_RECEIPT_FAMILIES) test('human key finds only its canonical ' + family.family + ' family', () => {
  const db = fixture();
  try {
    const id = family.operator ? calendarOperatorRequestId(scopeId, principal, requestId) : calendarHumanRequestId(scopeId, principal, requestId);
    db.createStrict(family.table, input(id));
    const claim = readCalendarHumanKeyClaim(db, scopeId, principal, requestId);
    expect(claim?.family).toBe(family.family);
    expect(claim?.table).toBe(family.table);
    expect(claim?.row.id).toBe(id);
    expect(Object.isFrozen(claim)).toBe(true);
    expect(Object.isFrozen(claim!.row)).toBe(true);
    expect(readCalendarHumanKeyClaim(db, 'tenant:other', principal, requestId)).toBeNull();
    expect(readCalendarHumanKeyClaim(db, scopeId, 'user:other', requestId)).toBeNull();
    expect(readCalendarHumanKeyClaim(db, scopeId, principal, 'other-request')).toBeNull();
  } finally { db.dispose(); }
});

test('old partial realms remain readable, missing families never create tables or changes', () => {
  const db = fixture(['_calendar_receipts']);
  try {
    const before = db.currentSeq;
    expect(readCalendarHumanKeyClaim(db, scopeId, principal, requestId)).toBeNull();
    expect(db.hasTable('_calendar_series_receipts')).toBe(false);
    expect(db.hasTable('_calendar_series_child_receipts')).toBe(false);
    expect(db.currentSeq).toBe(before);
    db.createStrict('_calendar_receipts', input());
    expect(readCalendarHumanKeyClaim(db, scopeId, principal, requestId)?.family).toBe('ordinary');
    expect(calendarHumanRequestId(scopeId, principal, requestId)).toBe(calendarHash([scopeId, principal, requestId]));
  } finally { db.dispose(); }
});

test('cross-family corrupt accepted keys fail closed; human/native namespaces stay separate', () => {
  const db = fixture([...CALENDAR_HUMAN_RECEIPT_FAMILIES.map(row => row.table), '_calendar_series_native_receipts']);
  try {
    const native = calendarHash(['calendar-series-native-v1', scopeId, 'owner', 'series', 1, 'prepare', requestId]);
    db.createStrict('_calendar_series_native_receipts', input(native));
    expect(readCalendarHumanKeyClaim(db, scopeId, principal, requestId)).toBeNull();
    db.createStrict('_calendar_series_receipts', input());
    db.createStrict('_calendar_integration_operator_requests', input(calendarOperatorRequestId(scopeId, principal, requestId)));
    expect(() => readCalendarHumanKeyClaim(db, scopeId, principal, requestId)).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
  } finally { db.dispose(); }
});

test('a corrupt row under a canonical key never gets trusted by its primary key alone', () => {
  const db = fixture(['_calendar_series_receipts']);
  try {
    db.createStrict('_calendar_series_receipts', { ...input(), scope_id: 'tenant:other' });
    expect(() => readCalendarHumanKeyClaim(db, scopeId, principal, requestId)).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
  } finally { db.dispose(); }
});

test('namespace resolution has nine fixed point probes and no retained-history query', () => {
  const db = fixture();
  try {
    const probes: string[] = [];
    const read = { hasTable: (table: string) => db.hasTable(table), get: (table: string, id: string) => { probes.push(table); return db.get(table, id); } };
    const before = db.currentSeq;
    expect(CALENDAR_HUMAN_RECEIPT_FAMILIES).toHaveLength(9);
    expect(readCalendarHumanKeyClaim(read, scopeId, principal, requestId)).toBeNull();
    expect(probes).toEqual(CALENDAR_HUMAN_RECEIPT_FAMILIES.map(row => row.table));
    expect(db.currentSeq).toBe(before);
  } finally { db.dispose(); }
});

test('selected-child human acceptance occupies the original key without invoking an edit or compiler', () => {
  const db = fixture(['_calendar_series_child_receipts']);
  try {
    const accepted = input(); db.createStrict('_calendar_series_child_receipts', accepted);
    const before = db.currentSeq, bytes = db.getRawDatabase().serialize();
    expect(readCalendarHumanKeyClaim(db, scopeId, principal, requestId)).toEqual({
      family: 'series-child', table: '_calendar_series_child_receipts', row: accepted,
    });
    expect(db.currentSeq).toBe(before);
    expect(db.getRawDatabase().serialize()).toEqual(bytes);
    expect(db.hasTable('_calendar_receipts')).toBe(false);
    expect(db.hasTable('_calendar_series_native_receipts')).toBe(false);
  } finally { db.dispose(); }
});

test('a selected-child key colliding with any earlier family is corruption in either insertion order', () => {
  const child = '_calendar_series_child_receipts';
  for (const family of CALENDAR_HUMAN_RECEIPT_FAMILIES.filter(row => row.family !== 'series-child')) {
    for (const childFirst of [true, false]) {
      const db = fixture([family.table, child]);
      try {
        const priorId = family.operator ? calendarOperatorRequestId(scopeId, principal, requestId) : calendarHumanRequestId(scopeId, principal, requestId);
        const entries = [[family.table, input(priorId)], [child, input()]] as const;
        for (const [table, value] of childFirst ? [...entries].reverse() : entries) db.createStrict(table, value);
        const before = db.currentSeq;
        expect(() => readCalendarHumanKeyClaim(db, scopeId, principal, requestId))
          .toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
        expect(db.currentSeq).toBe(before);
      } finally { db.dispose(); }
    }
  }
});

test('ordinary command intent refuses an accepted child key before parsing it as an ordinary receipt', () => {
  const db = fixture(['_calendar_series_child_receipts']);
  let session: ReturnType<typeof createDatabaseWriteCommandSession> | undefined;
  try {
    const intent = ['synthetic-operation', 'synthetic-target'];
    db.createStrict('_calendar_series_child_receipts', { ...input(), digest: calendarHash(intent) });
    session = createDatabaseWriteCommandSession(db);
    const actor = calendarActor({ scopeId, principal, userId: 'synthetic-user', manageAll: true, createOwn: true });
    const before = db.currentSeq, bytes = db.getRawDatabase().serialize(); let ran = false;
    expect(() => db.transaction(() => calendarIntent(session!.context, actor, requestId, intent, 'appointment', 'manage', () => {
      ran = true; throw new Error('The conflicting operation must not execute');
    }))).toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
    expect(ran).toBe(false); expect(db.currentSeq).toBe(before);
    expect(db.getRawDatabase().serialize()).toEqual(bytes);
  } finally { session?.close(); db.dispose(); }
});
