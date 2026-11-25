import { expect, spyOn, test } from 'bun:test';
import { resolve } from 'node:path';
import { DatabaseActorAuthorityCommitGuard } from './database-actor-authority-commit-guard';
import { DATABASE_ACTOR_OPERATIONS, type DatabaseActorBindPayload } from './database-actor-protocol';
import { DatabaseActorRuntime } from './database-actor-runtime';
import { DatabaseError } from './database-error';
import type { DatabaseExecutorValue } from './database-executor';
import { createDatabaseRef } from './database-file';
import { defineDatabaseRealm } from './database-realm';

const tables = { items: { id: 'TEXT PRIMARY KEY' } };
const realm = defineDatabaseRealm({
  name: 'synthetic-actor-required-commit-fence',
  version: '1',
  tables,
  migrations: [{ version: '001', description: 'Synthetic no-file bind fixture', up() {} }],
  migrationTableStages: [{ version: '001', tables }],
});
const fileIdentity = { device: '12', inode: '34' };
// No physical file or SQLite handle is part of the fixture. When a probe
// falls through to the native opener, a child of /dev/null cannot be opened.
const syntheticPath = (name: string) => resolve('/dev/null/zero-actor-commit-fence-test', name);
const bind = {
  databaseRef: createDatabaseRef('synthetic-required-commit-fence'),
  filePath: syntheticPath('db.sqlite'),
  fileIdentity,
  instanceId: '00000000-0000-4000-8000-000000000001',
  actorLiveness: {
    filePath: syntheticPath('liveness.sqlite'),
    fileIdentity,
    generation: '00000000-0000-4000-8000-000000000002',
  },
  placement: { mode: 'file' },
  realmFingerprint: realm.fingerprint,
  sqlite: {},
} as const satisfies DatabaseActorBindPayload;
const authorityCommitFence = {
  systemDatabasePath: syntheticPath('system.sqlite'), systemDatabaseIdentity: fileIdentity,
};

test('required writer fence rejects a detached bind before the writer opener', () => {
  const actor = new DatabaseActorRuntime({ role: 'writer', realm, requireWriterCommitFence: true });
  const run = (payload: DatabaseExecutorValue) => actor.handle({
    operation: DATABASE_ACTOR_OPERATIONS.bindWriter, kind: 'write', payload,
  });
  try {
    expect(() => run(bind)).toThrow(expect.objectContaining({
      code: 'DATABASE_AUTHORITY_CHANGED', outcome: 'not-started', retryable: false,
    }));
    expect(() => run({ ...bind, requireWriterCommitFence: false })).toThrow(expect.objectContaining({
      code: 'DATABASE_PAYLOAD_INVALID', outcome: 'not-started',
    }));
    // When the fence is supplied, the separate staged-realm openAdmission
    // check rejects before file access. Presence alone never binds the actor.
    expect(() => run({ ...bind, authorityCommitFence }))
      .toThrow(expect.objectContaining({ code: 'DATABASE_CONFIG_INVALID', outcome: 'not-started' }));
    expect(actor.diagnostics()).toMatchObject({ state: 'unbound', databaseRef: null, realmFingerprint: realm.fingerprint });
  } finally { actor.close(); }
});

test('strict bind preflights SYSTEM before the target, while legacy bind keeps its ordering', () => {
  const strict = new DatabaseActorRuntime({ role: 'writer', realm, requireWriterCommitFence: true });
  const legacy = new DatabaseActorRuntime({ role: 'writer', realm });
  const prepare = spyOn(DatabaseActorAuthorityCommitGuard, 'prepare').mockImplementation(() => {
    throw new DatabaseError('DATABASE_SCHEMA_MISMATCH', 'Synthetic SYSTEM fence refusal.');
  });
  const bindRequest = { operation: DATABASE_ACTOR_OPERATIONS.bindWriter, kind: 'write', payload: {
    ...bind, authorityCommitFence, openAdmission: { schema: 'current' },
  } } as const;
  try {
    // Target liveness points to an impossible path. Only an earlier SYSTEM
    // verification can produce the distinct source-side schema refusal.
    expect(() => strict.handle(bindRequest)).toThrow(expect.objectContaining({ code: 'DATABASE_SCHEMA_MISMATCH', outcome: 'not-started' }));
    expect(prepare).toHaveBeenCalledWith(authorityCommitFence);
    expect(() => legacy.handle(bindRequest)).toThrow(expect.objectContaining({ code: 'DATABASE_OPEN_FAILED', outcome: 'not-started' }));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(strict.diagnostics().state).toBe('unbound');
    expect(legacy.diagnostics().state).toBe('unbound');
  } finally { prepare.mockRestore(); strict.close(); legacy.close(); }
});

test('strict bind releases the prepared fence if target startup fails before attachment', () => {
  const actor = new DatabaseActorRuntime({ role: 'writer', realm, requireWriterCommitFence: true });
  let closed = 0, attached = 0;
  const prepare = spyOn(DatabaseActorAuthorityCommitGuard, 'prepare').mockReturnValue({
    attach() { attached++; }, close() { closed++; },
  } as unknown as DatabaseActorAuthorityCommitGuard);
  try {
    expect(() => actor.handle({ operation: DATABASE_ACTOR_OPERATIONS.bindWriter, kind: 'write', payload: {
      ...bind, authorityCommitFence, openAdmission: { schema: 'current' },
    } })).toThrow(expect.objectContaining({ code: 'DATABASE_OPEN_FAILED', outcome: 'not-started' }));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(attached).toBe(0);
    expect(closed).toBe(1);
    expect(actor.diagnostics().state).toBe('unbound');
  } finally { prepare.mockRestore(); actor.close(); }
});

for (const options of [{}, { requireWriterCommitFence: false }] as const) {
  test(`unprotected writer keeps the existing bind path (${Object.hasOwn(options, 'requireWriterCommitFence') ? 'disabled' : 'default'})`, () => {
    const actor = new DatabaseActorRuntime({ role: 'writer', realm, ...options });
    try {
      // The missing staged-realm openAdmission, not the absent fence, is decisive.
      expect(() => actor.handle({ operation: DATABASE_ACTOR_OPERATIONS.bindWriter, kind: 'write', payload: bind }))
        .toThrow(expect.objectContaining({ code: 'DATABASE_CONFIG_INVALID', outcome: 'not-started' }));
      expect(actor.diagnostics()).toMatchObject({ state: 'unbound', databaseRef: null });
    } finally { actor.close(); }
  });
}

test('required writer fence does not alter reader admission', () => {
  const actor = new DatabaseActorRuntime({ role: 'reader', realm, requireWriterCommitFence: true });
  try {
    const placement = { mode: 'hot', durability: 'on-write', maxBytes: 16 * 1024 * 1024 } as const;
    // A reader without a fence still reaches the existing placement refusal.
    expect(() => actor.handle({ operation: DATABASE_ACTOR_OPERATIONS.bindReader, kind: 'read', payload: { ...bind, placement } }))
      .toThrow(expect.objectContaining({ code: 'DATABASE_OPERATION_UNSUPPORTED', outcome: 'not-started' }));
    expect(actor.diagnostics()).toMatchObject({ state: 'unbound', databaseRef: null });
  } finally { actor.close(); }
});
