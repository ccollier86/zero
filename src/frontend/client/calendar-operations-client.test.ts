import { expect, test } from 'bun:test';
import { createCalendarClient } from './calendar-client';
import type { FetchInit } from './sdk';

const expected = { id: 'a'.repeat(64), epoch: 3, policyDigest: 'b'.repeat(64) };
const input = { expected, idempotencyKey: 'stop-3' };
const receipt = { requestId: input.idempotencyKey, ruleId: 'before', expected, action: 'retire',
  policy: expected, localState: 'retired', changed: true, acceptedAtMs: 42 } as const;

test('operator writes are detached and bound to the exact selection and receipt, never replayed on a lost response', async () => {
  const calls: Array<{ path: string; init?: FetchInit }> = [];
  let reply: unknown = { ...receipt, ruleId: 'other' };
  const client = createCalendarClient(async <T>(path: string, init?: FetchInit) => {
    calls.push({ path, init }); return reply as T;
  });
  try {
    const api = client.operations!;
    await expect(api.retire('before', { ...input, principal: 'forged' } as never)).rejects.toThrow();
    await expect(api.retire('before', { ...input, expected: { ...expected, epoch: -1 } })).rejects.toThrow();
    expect(calls).toHaveLength(0);
    await expect(api.retire('before', input)).rejects.toMatchObject({ outcome: 'unknown', idempotencyKey: 'stop-3', requiresReconciliation: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ path: '/api/calendar/operations/rules/before/retire', init: { method: 'POST', body: input } });
    reply = { receipt };
    expect(await api.requests.get('stop-3')).toEqual(receipt);
    expect(calls[1]?.path).toBe('/api/calendar/operations/requests/stop-3');
    await expect(api.requests.get('another')).rejects.toThrow();
    reply = { ...receipt, action: 'reactivate', localState: 'activating' };
    await expect(api.reactivate('before', input)).rejects.toMatchObject({ outcome: 'unknown' });
  } finally { client.clear(); }
});

test('inspection rejects unrecognized private facts and cannot publish across an authority change', async () => {
  const budget = { used: 0, limit: 10, remaining: 10 };
  const facts = { inspectedAtMs: 100, retained: { policies: budget, intents: budget }, rules: [],
    effects: { admittedButUnsettled: false }, evidenceOwnerRequired: true, snapshot: 'separate-source-and-jobs-observations',
    dispatch: { pending: false, unknown: false, blocked: false, accepted: false, claimed: false } } as const;
  let inspection: unknown = { ...facts, source: 'private' };
  const client = createCalendarClient(async <T>() => ({ inspection }) as T);
  try {
    await expect(client.operations!.inspect()).rejects.toMatchObject({ name: 'CalendarReadError' });
    inspection = facts;
    expect(await client.operations!.inspect()).toEqual(facts);
    const pending = client.operations!.inspect();
    client.clear();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  } finally { client.clear(); }
});
