/** Copied into a marked disposable app. Every framework import is a public package export. */
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createApp, defineZeroConfig, type AppConfig } from '@zero/framework/server';
import type { CalendarAppointmentTransitions, CalendarAppointmentView, CalendarCommandReceipt } from '@zero/framework/calendar/server';

export function managedCalendarConfig(): AppConfig {
  const root = process.cwd(), state = join(root, 'state');
  return defineZeroConfig({
    projectRoot: root, migrate: true, tables: {},
    db: { mode: 'file', path: join(state, 'application.sqlite'), synchronous: 'FULL' },
    systemDb: { mode: 'file', path: join(state, 'system.sqlite'), synchronous: 'FULL' },
    auth: { bootstrap: 'public', registration: { mode: 'public' }, accountEmails: { passwordReset: false } },
    calendar: { rootDirectory: join(state, 'calendar'), timezone: 'UTC', clinical: true, recurrence: true },
    jobs: { rootDirectory: join(state, 'jobs') }, workflows: {}, workers: false,
    appDir: join(root, 'app'), outDir: join(root, 'public-build'), generatedDir: join(root, 'generated'),
    storageDir: join(state, 'storage'), themeFoundation: 'legacy',
    logging: false, observability: { console: false }, blog: false, messaging: false,
    ai: false, email: false, vector: false, kv: false, pdf: false,
    serverResourcesDir: false, serverPluginsDir: false, serverMiddlewareDir: false,
    serverEndpointsDir: false, serverRoutesDir: false, resourceRoutes: false,
  });
}

export async function exerciseManagedCalendar(config: AppConfig) {
  const mode = process.argv[2];
  assert(mode === 'source' || mode === 'bundle' || mode === 'reopen');
  const marker = await Bun.file('.storage-synthetic-fixture.json').json();
  assert(marker.kind === 'synthetic-test-fixture' && marker.project === 'zero-platform'
    && marker.label === 'calendar-compiler' && marker.run_id === process.env.CALENDAR_COMPILER_RUN);
  // Prove the official config adapter ran for the bundle; never pass a hand-built manifest to that path.
  assert.equal(config.frontendBuild?.frontend.pluginSsrRuntime === 'bundled', mode === 'bundle');
  const app = await createApp(mode === 'bundle' ? config : { ...config,
    frontendBuild: { version: 1, frontend: { themeFoundation: 'legacy', plugins: {} }, pluginIdentities: {} } });
  try {
    app.listen({ hostname: '127.0.0.1', port: 0 });
    const origin = 'http://127.0.0.1:' + app.server!.port;
    let token = '';
    async function request<T>(path: string, body?: unknown): Promise<T> {
      const response = await fetch(origin + path, {
        method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(45_000), redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const value = await response.json().catch(() => null);
      assert(response.status === 200 && value, mode + ' ' + path + ': HTTP ' + response.status + ' ' + (value?.code ?? 'no code'));
      return value as T;
    }
    const credentials = { username: 'fixture-scheduler', password: 'Synthetic-calendar-only-92!' };
    const identity = mode === 'source'
      ? await request<{ accessToken: string }>('/auth/register', { ...credentials, email: 'scheduler@example.test' })
      : await request<{ accessToken: string }>('/auth/login', credentials);
    assert(identity.accessToken); token = identity.accessToken;
    const receipt = async (key: string) => (await request<{ receipt: CalendarCommandReceipt }>('/api/calendar/receipts/' + key)).receipt;
    if (mode === 'source') {
      const resource = await request<CalendarCommandReceipt>('/api/calendar/resources', {
        resource: { label: 'Compiler fixture', kind: 'person', timeZone: 'UTC' }, options: { idempotencyKey: 'resource' },
      });
      const visit = await request<CalendarCommandReceipt>('/api/calendar/appointments', {
        appointment: { resourceIds: [resource.id], title: 'Synthetic visit', timeZone: 'UTC',
          startAt: '2031-01-01T10:00:00.000Z', endAt: '2031-01-01T11:00:00.000Z' }, options: { idempotencyKey: 'visit' },
      });
      assert.deepEqual(await receipt('visit'), visit);
    }
    const first = await receipt('visit');
    assert.equal(first.operation, 'appointment.created'); assert.equal(first.revision, 1);
    const path = '/api/calendar/appointments/' + encodeURIComponent(first.id);
    if (mode === 'bundle') {
      const before = await request<CalendarAppointmentTransitions>(path + '/transitions');
      assert(before.clinical); assert.equal(before.revision, 1);
      const checked = await request<CalendarCommandReceipt>(path + '/clinical', {
        clinical: { stage: 'checked-in', attention: 'none', waitingRoom: 'none', policyRevision: before.policyRevision },
        options: { expectedRevision: first.revision, idempotencyKey: 'arrive' },
      });
      assert.equal(checked.operation, 'appointment.clinical-changed'); assert.equal(checked.revision, 2);
      assert.deepEqual(await receipt('arrive'), checked);
    }
    const current = await request<CalendarAppointmentView>(path);
    assert.equal(current.id, first.id);
    assert.equal(current.revision, mode === 'source' ? 1 : 2);
    if (mode !== 'source') {
      assert.equal(current.clinical?.stage, 'checked-in');
      assert.equal((await receipt('arrive')).id, first.id);
    }
  } finally { await app.stop(true); }
  await Bun.write(mode + '.closed', marker.run_id);
}
