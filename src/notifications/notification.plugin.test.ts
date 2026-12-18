/**
 * notification.plugin.test.ts
 *
 * Exercises notification HTTP routes through the real Elysia lifecycle. Service
 * unit behavior is covered by direct state checks here; the focus is auth,
 * validation, and server-owned receipt mutation paths.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import { createReactiveDB, type ReactiveDB } from '../sync/reactive-db';
import { createAuthPlugin, getAuthStore, getTokenService } from '../auth/auth.plugin';
import { createAuthMiddleware } from '../auth/auth.middleware';
import { createNotificationPlugin, getNotificationService } from './notification.plugin';
import type { NotificationRecord, NotificationReceiptRecord } from './types';
import type { UserRecord } from '../auth/types';

let db: ReactiveDB;
let app: ReturnType<typeof createApp> | null = null;
let baseUrl = '';

function createApp(db: ReactiveDB) {
  return new Elysia()
    .use(createAuthPlugin({ db, bootstrap: 'public' }))
    .use(createAuthMiddleware(getTokenService))
    .use(createNotificationPlugin({ db }))
    .listen(0);
}

async function waitForPlugins(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    if (getAuthStore() && getTokenService() && getNotificationService()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('Plugins did not start');
}

async function createUser(role = 'user'): Promise<{
  user: UserRecord;
  token: string;
}> {
  const suffix = crypto.randomUUID();
  const user = await getAuthStore()!.createUser({
    username: `${role}_${suffix}`,
    email: `${role}_${suffix}@test.local`,
    password: 'password123',
    role,
  });
  const tokens = await getTokenService()!.issueTokenPair(user);
  return { user, token: tokens.accessToken };
}

async function post(path: string, token?: string): Promise<{
  status: number;
  data: Record<string, unknown>;
}> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}${path}`, { method: 'POST', headers });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data: data as Record<string, unknown> };
}

async function get(path: string, token?: string): Promise<{
  status: number;
  data: Record<string, unknown>;
}> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}${path}`, { headers });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data: data as Record<string, unknown> };
}

function createNotification(userId: string, title: string): NotificationRecord {
  return getNotificationService()!.notify(userId, { title });
}

function getReceipt(notificationId: string, userId: string): NotificationReceiptRecord | null {
  const receiptId = `r_${notificationId}_${userId}`;
  return db.queryOne('notification_receipts', receiptId) as NotificationReceiptRecord | null;
}

beforeAll(async () => {
  db = createReactiveDB({ mode: 'memory' });
  app = createApp(db);
  baseUrl = `http://localhost:${app.server!.port}`;
  await waitForPlugins();
});

afterAll(async () => {
  await app?.stop();
  app = null;
  db.dispose();
});

describe('notification receipt routes', () => {
  test('manager metadata cannot manufacture a recipient-specific chat mention', async () => {
    const { user, token } = await createUser('admin');
    const chat = { version: 1, kind: 'chat', conversationId: 'conversation', messageId: 'message' };
    const send = (metadata: string) => fetch(`${baseUrl}/notifications`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Synthetic update', targetType: 'user', targetValue: user.userId, metadata }),
    });
    const before = db.query('notifications').length;
    const spoof = await send(' '.repeat(2049) + JSON.stringify({ zero: { ...chat, mention: true } }));
    expect(spoof.status).toBe(400);
    await spoof.body?.cancel();
    const sibling = await send(JSON.stringify({ zero: chat, zeroMention: true }));
    expect(sibling.status).toBe(400);
    await sibling.body?.cancel();
    expect(db.query('notifications').length).toBe(before);
    const ordinary = { zero: chat, mention: true, custom: { mention: true } };
    const accepted = await send(JSON.stringify(ordinary));
    expect(accepted.status).toBe(200);
    const body = await accepted.json() as { notification: NotificationRecord };
    expect(JSON.parse(body.notification.metadata!)).toEqual(ordinary);
  });

  test('rejects malformed targeting, metadata and display enums without creating a notice', async () => {
    const { token } = await createUser('admin');
    const invalidBodies = [
      { title: 'Invalid metadata syntax', metadata: '{' },
      { title: 'Invalid metadata shape', metadata: '[]' },
      { title: 'Invalid recipients syntax', targetType: 'users', targetValue: '{' },
      { title: 'Invalid recipients shape', targetType: 'users', targetValue: '"recipient"' },
      { title: 'Invalid empty recipients', targetType: 'users', targetValue: '[]' },
      { title: 'Invalid recipient element', targetType: 'users', targetValue: '[1]' },
      { title: 'Invalid target mode', targetType: 'unknown' },
      { title: 'Invalid type', type: 'unknown' },
      { title: 'Invalid priority', priority: 'unknown' },
    ];
    const countBefore = db.query('notifications').length;
    for (const body of invalidBodies) {
      const response = await fetch(`${baseUrl}/notifications`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect([400, 422]).toContain(response.status);
    }
    for (const path of ['/broadcast', '/notify/recipient', '/notify-role/member']) {
      const response = await fetch(`${baseUrl}/notifications${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Invalid shortcut type', type: 'unknown' }),
      });
      expect(response.status).toBe(422);
    }
    expect(db.query('notifications').length).toBe(countBefore);
  });

  test('retains valid JSON-encoded recipients and metadata in the create contract', async () => {
    const { user, token } = await createUser('admin');
    const response = await fetch(`${baseUrl}/notifications`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Valid audience', type: 'success', priority: 'high',
        targetType: 'users', targetValue: JSON.stringify([user.userId]),
        metadata: JSON.stringify({ kind: 'synthetic' }),
      }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { notification: NotificationRecord };
    expect(JSON.parse(body.notification.target_value!)).toEqual([user.userId]);
    expect(JSON.parse(body.notification.metadata!)).toEqual({ kind: 'synthetic' });
    expect(body.notification.type).toBe('success');
    expect(body.notification.priority).toBe('high');
  });

  test('canonical service aliases create, read, list, and delete notifications', async () => {
    const { user } = await createUser();
    const service = getNotificationService()!;
    const notification = service.create({ title: 'Alias broadcast' });

    expect(service.get(notification.notification_id)?.title).toBe('Alias broadcast');
    expect(service.list(user.userId, user.role).some((item) => item.notification_id === notification.notification_id)).toBe(true);
    expect(service.delete(notification.notification_id)).toBe(true);
    expect(service.get(notification.notification_id)).toBeNull();
  });

  test('requires auth for receipt mutations', async () => {
    const { user } = await createUser();
    const notification = createNotification(user.userId, 'Needs auth');

    const result = await post(`/notifications/${notification.notification_id}/seen`);

    expect(result.status).toBe(401);
    expect(result.data.code).toBe('UNAUTHORIZED');
    expect(getReceipt(notification.notification_id, user.userId)).toBeNull();
  });

  test('returns notification detail only to its target', async () => {
    const { user: target, token: targetToken } = await createUser();
    const { token: otherToken } = await createUser();
    const { token: adminToken } = await createUser('admin');
    const notification = createNotification(target.userId, 'Private detail');

    const allowed = await get(`/notifications/${notification.notification_id}`, targetToken);
    expect(allowed.status).toBe(200);
    expect((allowed.data.notification as NotificationRecord).notification_id).toBe(
      notification.notification_id,
    );

    const denied = await get(`/notifications/${notification.notification_id}`, otherToken);
    expect(denied).toEqual({
      status: 404,
      data: { error: 'Not found', code: 'NOT_FOUND' },
    });

    const admin = await get(`/notifications/${notification.notification_id}`, adminToken);
    expect(admin).toEqual({
      status: 404,
      data: { error: 'Not found', code: 'NOT_FOUND' },
    });
  });

  test('applies all, user-list, and role targeting to detail reads', async () => {
    const { user, token } = await createUser('reviewer');
    const service = getNotificationService()!;
    const notifications = [
      service.broadcast({ title: 'Everyone' }),
      service.notifyUsers([user.userId], { title: 'Selected users' }),
      service.notifyRole('reviewer', { title: 'Reviewer role' }),
    ];

    for (const notification of notifications) {
      const result = await get(`/notifications/${notification.notification_id}`, token);
      expect(result.status).toBe(200);
      expect((result.data.notification as NotificationRecord).notification_id).toBe(
        notification.notification_id,
      );
    }
  });

  test('does not disclose notification existence to anonymous or non-target callers', async () => {
    const { user: target } = await createUser();
    const { token: otherToken } = await createUser();
    const notification = createNotification(target.userId, 'Private existence');

    const anonymous = await get(`/notifications/${notification.notification_id}`);
    expect(anonymous.status).toBe(401);
    expect(anonymous.data.code).toBe('UNAUTHORIZED');

    const missing = await get(
      `/notifications/n_${crypto.randomUUID()}`,
      otherToken,
    );
    expect(missing).toEqual({
      status: 404,
      data: { error: 'Not found', code: 'NOT_FOUND' },
    });
  });

  test('rejects receipt mutations for a guessed non-target notification ID', async () => {
    const { user: target } = await createUser();
    const { user: other, token: otherToken } = await createUser();
    const notification = createNotification(target.userId, 'Not yours');

    for (const action of ['seen', 'read', 'dismiss']) {
      const result = await post(
        `/notifications/${notification.notification_id}/${action}`,
        otherToken,
      );
      expect(result).toEqual({
        status: 404,
        data: { error: 'Not found', code: 'NOT_FOUND' },
      });
    }

    expect(getReceipt(notification.notification_id, other.userId)).toBeNull();
  });

  test('does not let administrator privilege create a non-target receipt', async () => {
    const { user: target } = await createUser();
    const { user: admin, token: adminToken } = await createUser('admin');
    const notification = createNotification(target.userId, 'Admin audit only');

    const result = await post(
      `/notifications/${notification.notification_id}/read`,
      adminToken,
    );

    expect(result).toEqual({
      status: 404,
      data: { error: 'Not found', code: 'NOT_FOUND' },
    });
    expect(getReceipt(notification.notification_id, admin.userId)).toBeNull();
  });

  test('marks one notification seen, read, and dismissed through HTTP routes', async () => {
    const { user, token } = await createUser();
    const notification = createNotification(user.userId, 'Route receipt');

    const seen = await post(`/notifications/${notification.notification_id}/seen`, token);
    expect(seen).toEqual({ status: 200, data: { ok: true } });

    const seenReceipt = getReceipt(notification.notification_id, user.userId);
    expect(typeof seenReceipt?.seen_at).toBe('number');
    expect(seenReceipt?.read_at).toBeNull();
    expect(seenReceipt?.dismissed_at).toBeNull();

    const read = await post(`/notifications/${notification.notification_id}/read`, token);
    expect(read).toEqual({ status: 200, data: { ok: true } });

    const readReceipt = getReceipt(notification.notification_id, user.userId);
    expect(typeof readReceipt?.seen_at).toBe('number');
    expect(typeof readReceipt?.read_at).toBe('number');
    expect(readReceipt?.dismissed_at).toBeNull();

    const dismissed = await post(`/notifications/${notification.notification_id}/dismiss`, token);
    expect(dismissed).toEqual({ status: 200, data: { ok: true } });

    const dismissedReceipt = getReceipt(notification.notification_id, user.userId);
    expect(typeof dismissedReceipt?.dismissed_at).toBe('number');
  });

  test('marks all visible notifications seen and read through HTTP routes', async () => {
    const { user, token } = await createUser();
    const { user: otherUser } = await createUser();

    const first = createNotification(user.userId, 'First');
    const second = createNotification(user.userId, 'Second');
    const hidden = createNotification(otherUser.userId, 'Other user');

    const seenAll = await post('/notifications/seen-all', token);
    expect(seenAll).toEqual({ status: 200, data: { ok: true } });

    expect(typeof getReceipt(first.notification_id, user.userId)?.seen_at).toBe('number');
    expect(typeof getReceipt(second.notification_id, user.userId)?.seen_at).toBe('number');
    expect(getReceipt(hidden.notification_id, user.userId)).toBeNull();

    const readAll = await post('/notifications/read-all', token);
    expect(readAll).toEqual({ status: 200, data: { ok: true } });

    expect(typeof getReceipt(first.notification_id, user.userId)?.read_at).toBe('number');
    expect(typeof getReceipt(second.notification_id, user.userId)?.read_at).toBe('number');
    expect(getReceipt(hidden.notification_id, user.userId)).toBeNull();
  });
});
