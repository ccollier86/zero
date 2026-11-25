/** Drain SQL against the actual historical migration in an owned MEMORY DB.
 * Does not open a filesystem path, launch an actor or call the offline driver. */
import { expect, test } from 'bun:test';
import { assertDatabaseRealmCurrentMigrationSource, assertDatabaseRealmMigrationSource } from '../databases/database-realm-migration-tables';
import { Migrator } from '../migrations/migrator';
import { calendarSeriesAdoptedEditRealm } from './series-adopted-edit-realm';
import { calendarSeriesChildrenRealm } from './series-children-realm';
import { assertCalendarSeriesOwnerTransitionDrained } from './series-owner-transition-native';
import { seriesMaterializationMemoryFixture } from './test-support/series-materialization-fixture';

test('predecessor drain proof uses admitted indexes and refuses nonterminal preparations', () => {
  const fixture = seriesMaterializationMemoryFixture();
  try {
    const migrator = new Migrator({ database: fixture.db, dbPath: ':memory:', createBackups: false, log() {},
      migrations: calendarSeriesChildrenRealm.migrations, migrationTableStages: calendarSeriesChildrenRealm.migrationTableStages });
    try { expect(migrator.run('022')).toEqual(['022']); } finally { migrator.dispose(); }
    expect(() => assertCalendarSeriesOwnerTransitionDrained(fixture.db)).not.toThrow();
    const plans = [
      "SELECT 1 FROM main._calendar_series_run_state INDEXED BY calendar_series_run_due WHERE state IN ('preparing','blocked','sealed') LIMIT 1",
      "SELECT 1 FROM main._calendar_series_preparations INDEXED BY calendar_series_preparation_due WHERE state IN ('preparing','blocked') LIMIT 1",
    ].map(sql => fixture.db.query<{ detail: string }, []>('EXPLAIN QUERY PLAN ' + sql).all().map(row => row.detail).join('\n'));
    expect(plans[0]).toContain('SEARCH'); expect(plans[0]).toContain('calendar_series_run_due');
    expect(plans[1]).toContain('SEARCH'); expect(plans[1]).toContain('calendar_series_preparation_due');
    fixture.accept();
    expect(() => assertCalendarSeriesOwnerTransitionDrained(fixture.db)).toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_READY' }));
  } finally { fixture.close(); }
}, 30_000);

test('024 recovery registry admits the exact durable 023 intermediate without treating it as either current endpoint', () => {
  const fixture = seriesMaterializationMemoryFixture();
  try {
    const db = fixture.db, prior = calendarSeriesChildrenRealm, next = calendarSeriesAdoptedEditRealm;
    const migrator = new Migrator({ database: db, dbPath: ':memory:', createBackups: false, log() {},
      migrations: next.migrations, migrationTableStages: next.migrationTableStages });
    try {
      expect(migrator.run('022')).toEqual(['022']);
      expect(assertDatabaseRealmCurrentMigrationSource(db, prior.migrationTableStages!, prior.migrations)).toBe(22);
      expect(migrator.run('023')).toEqual(['023']);
      expect(assertDatabaseRealmMigrationSource(db, next.migrationTableStages!, next.migrations)).toBe(23);
      expect(() => assertDatabaseRealmCurrentMigrationSource(db, prior.migrationTableStages!, prior.migrations)).toThrow();
      expect(() => assertDatabaseRealmCurrentMigrationSource(db, next.migrationTableStages!, next.migrations)).toThrow();
      expect(() => assertCalendarSeriesOwnerTransitionDrained(db)).not.toThrow();
      expect(migrator.run('024')).toEqual(['024']);
      expect(assertDatabaseRealmCurrentMigrationSource(db, next.migrationTableStages!, next.migrations)).toBe(24);
      expect(() => assertCalendarSeriesOwnerTransitionDrained(db)).not.toThrow();
    } finally { migrator.dispose(); }
  } finally { fixture.close(); }
}, 30_000);
