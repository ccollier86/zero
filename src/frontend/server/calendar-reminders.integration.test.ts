/** Managed Calendar → Jobs → Torrent → SYSTEM notification with file actors.
 * One allocator-owned fixture, no user paths, provider fakes or manually poked runners. */
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFile, mkdir, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allocateSyntheticFixture } from '../../test-support/synthetic-fixture';
import { CALENDAR_CORE_019_FINGERPRINT } from '../../calendar/integration-historical-realms';
import { managedCalendarRealm } from '../../calendar/managed-realm';
import { resolveDatabaseFile } from '../../databases/database-file';
import { runPlatformDoctor } from '../../doctor/platform-doctor';
import { createCalendarClient } from '../client/calendar-client';
import type { FetchInit } from '../client/sdk';
import type { EmailMessage } from '../../email/types';
import { createApp } from './app-factory';
import type { AppConfig } from './types';

function configuration(root: string): AppConfig {
  return {
    projectRoot: root,
    db: { mode: 'file', path: join(root, 'application.db'), synchronous: 'FULL' },
    systemDb: { mode: 'file', path: join(root, 'system.db'), synchronous: 'FULL' },
    tables: {}, migrate: true,
    auth: { bootstrap: 'public', registration: { mode: 'public' }, accountEmails: { passwordReset: false } },
    calendar: { timezone: 'UTC', rootDirectory: join(root, 'private-calendar'), participants: { userEligibility: 'user' },
      reminders: { mode: 'active', rules: [{ id: 'before', version: '1', channel: 'notification',
        dueOffsetMs: -60_000, maxLatenessMs: 60_000 }] } },
    workflows: {}, jobs: { rootDirectory: join(root, 'private-jobs') },
    logging: false, workers: false, messaging: false, blog: false, email: false, ai: false, vector: false, kv: false, pdf: false,
    appDir: join(root, 'app'), outDir: join(root, 'build'), generatedDir: join(root, 'generated'), storageDir: join(root, 'storage'),
    themeFoundation: 'legacy', frontendBuild: { version: 1, frontend: { themeFoundation: 'legacy', plugins: {} }, pluginIdentities: {} },
    serverPluginsDir: false, serverResourcesDir: false, serverMiddlewareDir: false,
    serverEndpointsDir: false, serverRoutesDir: false, resourceRoutes: false, observability: { console: false },
  };
}

async function register(origin: string, username: string, login = false) {
  const response = await fetch(origin + (login ? '/auth/login' : '/auth/register'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, ...(login ? {} : { email: username + '@example.test' }), password: 'Fixture-only-password-123!' }) });
  expect(response.status).toBe(200);
  const identity = await response.json() as { accessToken: string; user: { userId: string } };
  async function request<T>(path: string, init?: FetchInit): Promise<T> {
    const result = await fetch(origin + path, { method: init?.method ?? 'GET', signal: init?.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + identity.accessToken },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
    const parsed = await result.json() as { code?: string };
    if (!result.ok) throw Object.assign(new Error(parsed.code ?? 'Synthetic request failed'), { status: result.status, body: parsed });
    return parsed as T;
  }
  return {
    userId: identity.user.userId, request,
    async reminders() {
      const page = await request<{ notifications: { title: string }[] }>('/notifications');
      return page.notifications.filter(item => item.title === 'Appointment reminder');
    },
  };
}

/** A rule can already be active while the same wake is still dispatching.
 * Observe publication of this fixture's lone owner before interrupting intake. */
async function waitForWakePublication(root: string) {
  const db = new Database(join(root, 'system.db'), { readonly: true, strict: true });
  try {
    const read = db.query<{ ready: number }, [number]>(`SELECT 1 AS ready FROM _calendar_integration_wakes
      WHERE classification='ready' AND published_generation=dirty_generation AND (wake_at IS NULL OR wake_at>?) LIMIT 1`);
    const until = Date.now() + 15_000;
    while (Date.now() < until) {
      if (read.get(Date.now() + 250)) return;
      await Bun.sleep(100);
    }
    throw new Error('Calendar did not publish its next wake before shutdown');
  } finally { db.close(true); }
}

test('managed calendar sends one private reminder to the eligible participant, never the organizer by default', async () => {
  const fixture = await allocateSyntheticFixture(process.platform === 'darwin'
    ? '/Volumes/code-bank/tmp/scratch/zero-platform/calendar-reminder-runtime' : join(tmpdir(), 'zero-calendar-reminder'), 'calendar-reminders');
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    await mkdir(join(fixture.root, 'app'));
    app = await createApp(configuration(fixture.root));
    app.listen({ hostname: '127.0.0.1', port: 0, idleTimeout: 60 });
    const origin = 'http://127.0.0.1:' + app.server!.port;
    const organizer = await register(origin, 'organizer'), guest = await register(origin, 'guest');
    const client = createCalendarClient(organizer.request), visitor = createCalendarClient(guest.request);
    try {
      const operations = client.operations!;
      await expect(visitor.operations!.inspect()).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
      expect(await operations.inspect()).toBeNull();
      const resource = await client.resources.create({ label: 'PRIVATE_ROOM', kind: 'room', timeZone: 'UTC' }, { idempotencyKey: 'room' });
      await client.resources.setGrants(resource.id, guest.userId, ['details'], { expectedRevision: 1, idempotencyKey: 'grant' });
      expect(await client.resources.getGrants(resource.id, guest.userId)).toEqual({
        resourceId: resource.id, userId: guest.userId, resourceRevision: 2, grants: ['details'],
      });
      const now = Date.now();
      const input = { resourceIds: [resource.id], title: 'PRIVATE_APPOINTMENT', timeZone: 'UTC',
        startAt: new Date(now + 60_000).toISOString(), endAt: new Date(now + 120_000).toISOString(),
        participants: [{ kind: 'guardian-user', userId: guest.userId }] } as const;
      const control = { idempotencyKey: 'booking' };
      const receipt = await client.appointments.create(input, control);
      expect(await client.appointments.create(input, control)).toEqual(receipt);
      const until = Date.now() + 25_000;
      let notices = await guest.reminders();
      while (!notices.length && Date.now() < until) {
        await Bun.sleep(120);
        notices = await guest.reminders();
      }
      expect(notices).toHaveLength(1);
      expect(JSON.stringify(notices)).not.toContain('PRIVATE_');
      expect(await organizer.reminders()).toEqual([]);
      let facts = await operations.inspect();
      while (!facts?.effects.reminders?.nativeNotice && Date.now() < until) {
        await Bun.sleep(120);
        facts = await operations.inspect();
      }
      expect(facts?.effects.reminders).toEqual({ nativeNotice: true, emptyAudience: false, unknown: false, reviewRequired: false });
      expect(JSON.stringify(facts)).not.toMatch(/PRIVATE_|src_|transport|notificationId|userId/);
      const rule = facts!.rules[0]!;
      expect(rule).toMatchObject({ ruleId: 'before', state: 'active', configured: true, downstream: { state: 'active' } });
      const retire = { idempotencyKey: 'retirement', expected: rule.selection };
      await expect(visitor.operations!.retire(rule.ruleId, retire)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
      expect(await operations.requests.get(retire.idempotencyKey)).toBeNull();
      const retired = await operations.retire(rule.ruleId, retire);
      expect(retired).toMatchObject({ localState: 'retired', changed: true });
      expect(await operations.retire(rule.ruleId, retire)).toEqual(retired);
      expect(await operations.requests.get(retire.idempotencyKey)).toEqual(retired);
      await expect(visitor.operations!.requests.get(retire.idempotencyKey)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
      const settleBy = Date.now() + 20_000;
      let current = (await operations.inspect())!.rules[0]!;
      while ((current.pendingControl || current.downstream?.state !== 'retired') && Date.now() < settleBy) {
        await Bun.sleep(150);
        current = (await operations.inspect())!.rules[0]!;
      }
      expect(current).toMatchObject({ state: 'retired', pendingControl: null, downstream: { state: 'retired' } });
      const activated = await operations.reactivate(rule.ruleId, { idempotencyKey: 'restart', expected: current.selection });
      expect(activated).toMatchObject({ localState: 'activating', policy: { epoch: rule.selection.epoch + 1 } });
      expect(await operations.requests.get('restart')).toEqual(activated);
      // The command receipt is local acceptance. Stopping while the Jobs
      // registration is in flight would intentionally report outcome unknown.
      const activeBy = Date.now() + 20_000;
      current = (await operations.inspect())!.rules[0]!;
      while ((current.pendingControl || current.state !== 'active' || current.downstream?.state !== 'active'
        || !current.downstream.matchesPolicy) && Date.now() < activeBy) {
        await Bun.sleep(150);
        current = (await operations.inspect())!.rules[0]!;
      }
      expect(current).toMatchObject({ state: 'active', pendingControl: null, selection: { epoch: activated.policy.epoch },
        downstream: { state: 'active', matchesPolicy: true } });
      expect(await guest.reminders()).toHaveLength(1);
      await waitForWakePublication(fixture.root);
    } finally { visitor.clear(); client.clear(); }
  } finally {
    try { if (app) await app.stop(true); }
    finally { await fixture.cleanup(); }
  }
}, 90_000);

test('managed email reminders use live verified Guardian mailboxes and retain partial results without duplicate dispatch', async () => {
  const fixture = await allocateSyntheticFixture(process.platform === 'darwin'
    ? '/Volumes/code-bank/tmp/scratch/zero-platform/calendar-reminder-runtime' : join(tmpdir(), 'zero-calendar-reminder'), 'calendar-mail');
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    await mkdir(join(fixture.root, 'app'));
    const config = configuration(fixture.root), envelopes: EmailMessage[] = [], tokens = new Map<string, string>();
    app = await createApp({ ...config,
      app: { name: 'Fixture only', publicUrl: 'https://example.test' },
      auth: { bootstrap: 'public', registration: { mode: 'public' }, userProfile: { contacts: { enabled: true, email: { verify: true } } },
        account: { allowAdminMarkEmailVerified: true },
        accountEmails: { passwordReset: false } },
      calendar: { ...(config.calendar as object), reminders: { mode: 'active', rules: [
        { id: 'before-mail', version: '1', channel: 'email', dueOffsetMs: -60_000, maxLatenessMs: 60_000 }] } },
      email: { from: 'sender@example.test', provider: { name: 'fixture-only',
        async send(message) {
          const to = String(message.to);
          if (message.tags?.action === 'contact_verification') {
            const token = message.text.match(/verify-contact\?token=([A-Za-z0-9_-]+)/)?.[1];
            if (token) tokens.set(to, token);
            return { provider: 'fixture-only', accepted: [to] };
          }
          envelopes.push(message);
          return to === 'refused@example.test' ? { provider: 'fixture-only', accepted: [], rejected: [to] }
            : { provider: 'fixture-only', accepted: [to] };
        },
      } },
    });
    app.listen({ hostname: '127.0.0.1', port: 0, idleTimeout: 60 });
    const origin = 'http://127.0.0.1:' + app.server!.port;
    const manager = await register(origin, 'manager'), accepted = await register(origin, 'accepted'),
      refused = await register(origin, 'refused'), unverified = await register(origin, 'unverified');
    // An administrative override of Guardian's login gate is not possession.
    await manager.request('/auth/admin/users/' + unverified.userId + '/verify-email', { method: 'POST', body: {} });
    for (const [target, address] of [[accepted, 'accepted@example.test'], [refused, 'refused@example.test']] as const) {
      await target.request('/auth/profile/contacts/email/verify', { method: 'POST', body: { expectedRevision: 1 } });
      const until = Date.now() + 10_000;
      while (!tokens.has(address) && Date.now() < until) await Bun.sleep(50);
      expect(tokens.has(address)).toBe(true);
      await target.request('/auth/profile/contacts/email/complete', { method: 'POST', body: { token: tokens.get(address)! } });
      tokens.delete(address);
    }
    const client = createCalendarClient(manager.request);
    try {
      const resource = await client.resources.create({ label: 'PRIVATE_ROOM', kind: 'room', timeZone: 'UTC' }, { idempotencyKey: 'mail-room' });
      const now = Date.now(), control = { idempotencyKey: 'mail-event' };
      const input = { resourceIds: [resource.id], title: 'PRIVATE_TITLE', timeZone: 'UTC',
        startAt: new Date(now + 60_000).toISOString(), endAt: new Date(now + 120_000).toISOString(),
        participants: [accepted, refused, unverified].map(user => ({ kind: 'guardian-user' as const, userId: user.userId })) };
      const receipt = await client.appointments.create(input, control);
      expect(await client.appointments.create(input, control)).toEqual(receipt);
      const until = Date.now() + 30_000;
      let facts = await client.operations!.inspect();
      while (!facts?.effects.reminders?.email?.partial && Date.now() < until) {
        await Bun.sleep(200); facts = await client.operations!.inspect();
      }
      expect(facts?.effects.reminders).toMatchObject({ nativeNotice: false, unknown: false,
        email: { accepted: true, rejected: true, partial: true, suppressed: false, unknown: false } });
      expect(JSON.stringify(facts)).not.toMatch(/@|PRIVATE_|userId|sender|recipient/);
      expect(envelopes.map(m => m.to).sort()).toEqual(['accepted@example.test', 'refused@example.test']);
      expect(new Set(envelopes.map(m => m.idempotencyKey)).size).toBe(2);
      for (const message of envelopes) {
        expect(message.subject).toBe('Appointment reminder');
        expect(message.cc).toBeUndefined(); expect(message.bcc).toBeUndefined();
        expect(message.text).not.toContain('PRIVATE');
      }
      expect(await accepted.reminders()).toHaveLength(0);
      await waitForWakePublication(fixture.root);
    } finally { client.clear(); }
  } finally {
    try { if (app) await app.stop(true); }
    finally { await fixture.cleanup(); }
  }
}, 90_000);

test('explicit managed setup resumes the same populated 019 file after interrupted SYSTEM publication', async () => {
  const fixture = await allocateSyntheticFixture(process.platform === 'darwin'
    ? '/Volumes/code-bank/tmp/scratch/zero-platform/calendar-reminder-runtime' : join(tmpdir(), 'zero-calendar-reminder'), 'calendar-adoption');
  const root = fixture.root, directory = join(root, 'private-calendar'), systemPath = join(root, 'system.db');
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  const start = async (config: AppConfig) => {
    app = await createApp(config);
    app.listen({ hostname: '127.0.0.1', port: 0, idleTimeout: 60 });
    return 'http://127.0.0.1:' + app.server!.port;
  };
  const stop = async () => { if (app) { await app.stop(true); app = undefined; } };
  const system = <T>(change: (database: Database) => T) => {
    const db = new Database(systemPath, { readwrite: true, strict: true });
    try { return change(db); } finally { db.close(true); }
  };
  const current = () => system(db => db.query<{ id: string; owner_id: string; realm_fingerprint: string }, []>(
    'SELECT id,owner_id,realm_fingerprint FROM _calendar_owners').get()!);
  try {
    await mkdir(join(root, 'app'));
    const base = configuration(root);
    const core = { ...base, calendar: { timezone: 'UTC', rootDirectory: directory } };
    const prepared = { ...base, calendar: { ...(base.calendar as object), prepareExisting: true } };
    const origin = await start(core);
    const account = await register(origin, 'scheduler');
    const client = createCalendarClient(account.request);
    const booking = await (async () => {
      try {
        const room = await client.resources.create({ label: 'Old room', timeZone: 'UTC', kind: 'room' }, { idempotencyKey: 'old-room' });
        const input = { resourceIds: [room.id], title: 'Old booking', timeZone: 'UTC',
          startAt: '2031-04-02T12:00:00.000Z', endAt: '2031-04-02T13:00:00.000Z' };
        const receipt = await client.appointments.create(input, { idempotencyKey: 'old-appointment' });
        return { input, receipt };
      } finally { client.clear(); await stop(); }
    })();
    const original = current(), file = resolveDatabaseFile(directory, original.id).path;
    const evidence = (config: AppConfig) => {
      const findings = runPlatformDoctor(config, { env: {}, projectRoot: root, usageAudit: false })
        .findings.filter(f => f.code.startsWith('calendar.'));
      for (const secret of [original.owner_id, booking.input.title, root]) expect(JSON.stringify(findings).includes(secret)).toBe(false);
      return findings.map(f => f.code);
    };
    expect(original.realm_fingerprint).toBe(CALENDAR_CORE_019_FINGERPRINT);
    const version = () => {
      const db = new Database(file, { readonly: true, strict: true });
      try { return db.query<{ version: string }, []>('SELECT max(version) AS version FROM _migrations').get()?.version; }
      finally { db.close(true); }
    };
    expect(version()).toBe('019');
    expect(evidence(base)).toContain('calendar.owners.preparation_required');
    await expect(start(base)).rejects.toThrow();
    expect(current()).toEqual(original);
    expect(version()).toBe('019');
    system(db => db.run(`CREATE TRIGGER synthetic_interrupt BEFORE UPDATE OF realm_fingerprint ON _calendar_owners
      WHEN NEW.realm_fingerprint<>OLD.realm_fingerprint BEGIN SELECT RAISE(ABORT, 'Synthetic interruption'); END`));
    await expect(start(prepared)).rejects.toThrow();
    expect(current()).toEqual(original);
    expect(version()).toBe('033');
    expect(system(db => db.query('SELECT status FROM _calendar_managed_adoptions').get())).toEqual({ status: 'prepared' });
    expect(evidence(prepared)).toContain('calendar.adoption.interrupted');
    system(db => db.run('DROP TRIGGER synthetic_interrupt'));
    // A byte-identical substitute has the same owner, ledger and instance
    // but is not the file admitted by the pre-migration SYSTEM checkpoint.
    const retained = join(root, 'retained-owner.sqlite'), substitute = join(root, 'substitute.sqlite');
    await rename(file, retained);
    try {
      await copyFile(retained, file);
      await expect(start(prepared)).rejects.toThrow();
      expect(current()).toEqual(original);
      await rename(file, substitute);
    } finally { await rename(retained, file); }
    const resumed = await start(prepared);
    const restored = createCalendarClient((await register(resumed, 'scheduler', true)).request);
    try {
      expect(await restored.appointments.get(booking.receipt.id)).toMatchObject({ title: booking.input.title, revision: 1 });
      expect(await restored.appointments.create(booking.input, { idempotencyKey: 'old-appointment' })).toEqual(booking.receipt);
      expect((await restored.operations!.inspect())?.retained.intents.used).toBe(0);
      await waitForWakePublication(fixture.root);
    } finally { restored.clear(); await stop(); }
    expect(current()).toEqual({ ...original, realm_fingerprint: managedCalendarRealm.fingerprint });
    expect(system(db => db.query('SELECT status FROM _calendar_managed_adoptions').get())).toEqual({ status: 'applied' });
    expect(evidence(base)).toContain('calendar.adoption.applied');
    expect(evidence(core)).toContain('calendar.owners.downgrade');
    await expect(start(core)).rejects.toThrow();
    expect(version()).toBe('033');
  } finally {
    try { await stop(); }
    finally { await fixture.cleanup(); }
  }
}, 135_000);
