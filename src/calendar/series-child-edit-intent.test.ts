import { expect, test } from 'bun:test';
import { CalendarError, type CalendarErrorCode } from './error';
import { calendarHumanRequestId } from './human-request-key';
import { normalizeCalendarSeriesChildEditRequest, normalizeCalendarSeriesChildReplacementCandidate,
  type CalendarSeriesChildEditContext, type CalendarSeriesChildEditRequest } from './series-child-edit-intent';
import { calendarHash, calendarJson } from './validation';

const context = (): CalendarSeriesChildEditContext => ({ scopeId: 'tenant:seller', principal: 'stable-session-principal', requestId: 'requested-edit' });
const limits = { maxResources: 16, maxParticipants: 100 };
const target = { appointmentId: 'child:stable', expectedChildRevision: 2 };
const startAt = '2026-12-01T10:00:00.000Z', endAt = '2026-12-01T10:45:00.000Z';
const cancel = { operation: 'cancel' as const, ...target };
function replace() {
  return { operation: 'replace', ...target,
    interval: { kind: 'timed-v1' as const, startAt, endAt, timeZone: 'utc', bufferBeforeMinutes: 5, bufferAfterMinutes: 10 },
    template: { resourceIds: ['room', 'chair'], title: 'Private appointment', appointmentType: { id: 'type', revision: 3 },
      visit: { mode: 'in-person' as const, location: { id: 'site', revision: 4 } },
      participants: [{ kind: 'guardian-user', userId: 'z' }, { kind: 'guardian-user', userId: 'a' }] } };
}
function replacement(request: CalendarSeriesChildEditRequest) {
  if (request.intent.operation !== 'replace') throw new Error('Expected a replacement.');
  return request.intent;
}
function rejects(run: () => unknown, code: CalendarErrorCode = 'CALENDAR_INPUT_INVALID') {
  try { run(); throw new Error('Invalid edit was accepted.'); }
  catch (error) {
    expect(error).toBeInstanceOf(CalendarError);
    expect((error as CalendarError).code).toBe(code);
    expect((error as Error).message).not.toContain('PRIVATE_DIAGNOSTIC');
  }
}

test('keeps one original human key and canonicalizes only the authored edit for its operation-specific digest', () => {
  const raw = replace();
  const alternate = { interval: { ...raw.interval, startAt: Date.parse(startAt), endAt: Date.parse(endAt) }, operation: raw.operation, ...target,
    template: { ...raw.template, resourceIds: [...raw.template.resourceIds].reverse(), participants: [...raw.template.participants].reverse() } };
  const first = normalizeCalendarSeriesChildEditRequest(raw, context), second = normalizeCalendarSeriesChildEditRequest(alternate, context);
  expect(first).toEqual(second);
  const { scopeId, principal, requestId } = context();
  expect(first.receiptId).toBe(calendarHumanRequestId(scopeId, principal, requestId));
  expect(first.intentDigest).toBe(calendarHash(['series.child.editOne.replace.v1', first.intent]));
  const cancellation = normalizeCalendarSeriesChildEditRequest(cancel, context);
  expect(cancellation.receiptId).toBe(first.receiptId);
  expect(cancellation.intentDigest).toBe(calendarHash(['series.child.editOne.cancel.v1', cancellation.intent]));
  expect(cancellation.intentDigest).not.toBe(first.intentDigest);
  for (const changed of [{ ...raw, appointmentId: 'other' }, { ...raw, expectedChildRevision: 3 },
    { ...raw, template: { ...raw.template, title: 'Changed' } }, { ...raw, interval: { ...raw.interval, timeZone: 'UTC' } },
    { ...raw, interval: { ...raw.interval, bufferAfterMinutes: 11 } }]) {
    const next = normalizeCalendarSeriesChildEditRequest(changed, context);
    expect(next.receiptId).toBe(first.receiptId);
    expect(next.intentDigest).not.toBe(first.intentDigest);
  }
  for (const changed of [{ scopeId: 'application' }, { principal: 'another-session-principal' }, { requestId: 'another-edit' }]) {
    const next = normalizeCalendarSeriesChildEditRequest(raw, () => ({ ...context(), ...changed }));
    expect(next.receiptId).not.toBe(first.receiptId);
    expect(next.intentDigest).toBe(first.intentDigest);
  }
});

test('normalized edit detaches all facts and round-trips without runtime-derived or mutable data', () => {
  const raw = replace(), ctx = { ...context() };
  let reads = 0;
  const request = normalizeCalendarSeriesChildEditRequest(raw, () => { reads++; return ctx; }), intent = replacement(request);
  expect(reads).toBe(1);
  expect(Object.keys(intent).sort()).toEqual(['appointmentId', 'expectedChildRevision', 'interval', 'operation', 'template']);
  expect(intent.template.resourceIds).toEqual(['chair', 'room']);
  expect(intent.template.participants.map(reference => reference.userId)).toEqual(['a', 'z']);
  expect(intent.interval).toEqual(raw.interval);
  expect(normalizeCalendarSeriesChildEditRequest(JSON.parse(calendarJson(intent)), context)).toEqual(request);
  if (intent.template.visit?.mode !== 'in-person') throw new Error('Expected the authored site.');
  for (const value of [request, intent, intent.interval, intent.template, intent.template.resourceIds, intent.template.appointmentType,
    intent.template.visit, intent.template.visit.location, intent.template.participants, ...intent.template.participants]) expect(Object.isFrozen(value)).toBe(true);
  raw.template.resourceIds.push('unseen'); raw.template.participants[0]!.userId = 'unseen'; raw.template.appointmentType.revision++;
  raw.template.visit.location.revision++; raw.interval.timeZone = 'invalid'; ctx.requestId = 'another-key';
  expect(intent.template.resourceIds).toEqual(['chair', 'room']); expect(intent.template.participants[1]?.userId).toBe('z');
  expect(intent.template.appointmentType?.revision).toBe(3); expect(intent.template.visit.location.revision).toBe(4);
  expect(intent.interval.timeZone).toBe('utc'); expect(request.requestId).toBe('requested-edit');
});

test('requires a complete closed replacement and rejects caller compiled facts and hostile data without inspection', () => {
  const raw = replace(); let touched = 0;
  const getter = { ...raw.template };
  Object.defineProperty(getter, 'participants', { enumerable: true, get() { touched++; throw new Error('PRIVATE_DIAGNOSTIC'); } });
  const proxy = new Proxy(raw.interval, { ownKeys() { touched++; throw new Error('PRIVATE_DIAGNOSTIC'); } });
  for (const body of [{ ...raw, template: getter }, { ...raw, interval: proxy }, { ...raw, reason: 'mixed branch' },
    { ...raw, interval: { ...raw.interval, startMs: 0 } }, { ...raw, interval: { ...raw.interval, occupiedEndMs: 0 } },
    { ...raw, interval: { kind: 'all-day-local-v1', startDate: '2026-12-01', endDate: '2026-12-02', timeZone: 'UTC' } },
    { ...raw, template: { ...raw.template, participantSnapshot: [] } },
    { ...raw, template: { ...raw.template, appointmentType: { ...raw.template.appointmentType, label: 'PRIVATE_DIAGNOSTIC' } } },
    { ...raw, template: { ...raw.template, visit: { mode: 'video', providerUrl: 'PRIVATE_DIAGNOSTIC' } } },
    { ...raw, template: { ...raw.template, visit: { mode: 'in-person', location: { id: 'site', revision: 4, label: 'PRIVATE_DIAGNOSTIC' } } } },
    { ...raw, template: { ...raw.template, participants: [{ kind: 'guardian-user', userId: 'u', email: 'PRIVATE_DIAGNOSTIC' }] } },
    { ...raw, template: { ...raw.template, resourceIds: ['a', 'a'] } }, { ...raw, template: { ...raw.template, resourceIds: [] } },
    { ...raw, template: { ...raw.template, resourceIds: Array.from({ length: 17 }, (_, i) => `r${i}`) } },
    { ...raw, template: { ...raw.template, participants: [{ kind: 'guardian-user', userId: 'a' }, { kind: 'guardian-user', userId: 'a' }] } },
    { ...raw, template: { ...raw.template, participants: Array.from({ length: 101 }, (_, i) => ({ kind: 'guardian-user', userId: `u${i}` })) } },
    { ...raw, appointmentId: 'bad/slash' }, { ...raw, expectedChildRevision: 0 }, { ...raw, expectedChildRevision: 1.5 }]) {
    rejects(() => normalizeCalendarSeriesChildEditRequest(body, context));
  }
  for (const [branch, value] of [['template', raw.template], ['interval', raw.interval]] as const) {
    for (const field of Object.keys(value)) {
      const partial: Record<string, unknown> = { ...value }; delete partial[field];
      rejects(() => normalizeCalendarSeriesChildEditRequest({ ...raw, [branch]: partial }, context));
    }
  }
  for (const field of Object.keys(raw)) {
    const partial: Record<string, unknown> = { ...raw }; delete partial[field];
    rejects(() => normalizeCalendarSeriesChildEditRequest(partial, context));
  }
  expect(touched).toBe(0);
});

test('closed branches never accept request namespace, actor, grant, nominal or private CAS fields', () => {
  let reads = 0;
  const read = () => { reads++; return context(); };
  for (const body of [replace(), cancel]) {
    for (const field of ['scopeId', 'principal', 'requestId', 'receiptId', 'intentDigest', 'actor', 'grant', 'seriesId', 'nominalKey',
      'versionId', 'viewId', 'selectionRevision', 'childExceptionRevision', 'resourceDigest']) {
      rejects(() => normalizeCalendarSeriesChildEditRequest({ ...body, [field]: 'forged' }, read));
    }
  }
  expect(reads).toBe(0);
  for (const invalidContext of [{ scopeId: 'invalid' }, { principal: '' }, { requestId: 'request/slash' }]) {
    rejects(() => normalizeCalendarSeriesChildEditRequest(cancel, () => ({ ...context(), ...invalidContext })));
  }
});

test('cancellation is a narrow intent with one optional normalized reason and no booking data', () => {
  const plain = normalizeCalendarSeriesChildEditRequest(cancel, context);
  expect(plain.intent).toEqual(cancel);
  const reason = normalizeCalendarSeriesChildEditRequest({ ...cancel, reason: '  Request withdrawn.  ' }, context);
  expect(reason.intent).toEqual({ ...cancel, reason: 'Request withdrawn.' });
  expect(reason).toEqual(normalizeCalendarSeriesChildEditRequest(reason.intent, context));
  expect(reason.intentDigest).not.toBe(plain.intentDigest);
  expect(Object.isFrozen(reason.intent)).toBe(true);
  for (const patch of [{ template: replace().template }, { interval: replace().interval }, { reason: null }, { reason: undefined }, { reason: '   ' },
    { reason: 'x'.repeat(1025) }, { reason: 'unsafe\nvalue' }, { resourceIds: [] }, { participantIds: [] }]) {
    rejects(() => normalizeCalendarSeriesChildEditRequest({ ...cancel, ...patch }, context));
  }
});

test('reconciliation facts never need the timezone or recurrence engine, even for an unknown zone', () => {
  const raw = replace(), key = 'Removed/Zone';
  const timezone = Object.getOwnPropertyDescriptor(Intl, 'DateTimeFormat'), temporal = Object.getOwnPropertyDescriptor(globalThis, 'Temporal');
  let timezoneReads = 0, recurrenceReads = 0;
  try {
    Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, get() { timezoneReads++; throw new Error('PRIVATE_DIAGNOSTIC'); } });
    Object.defineProperty(globalThis, 'Temporal', { configurable: true, get() { recurrenceReads++; throw new Error('PRIVATE_DIAGNOSTIC'); } });
    const request = normalizeCalendarSeriesChildEditRequest({ ...raw, interval: { ...raw.interval, timeZone: key } }, context);
    expect(replacement(request).interval.timeZone).toBe(key);
    expect(normalizeCalendarSeriesChildEditRequest(request.intent, context)).toEqual(request);
    expect(normalizeCalendarSeriesChildEditRequest(cancel, context).receiptId).toBe(request.receiptId);
    expect(timezoneReads).toBe(0); expect(recurrenceReads).toBe(0);
    rejects(() => normalizeCalendarSeriesChildReplacementCandidate(replacement(request), limits));
    expect(timezoneReads).toBe(1); expect(recurrenceReads).toBe(0);
  } finally {
    if (timezone) Object.defineProperty(Intl, 'DateTimeFormat', timezone);
    if (temporal) Object.defineProperty(globalThis, 'Temporal', temporal); else Reflect.deleteProperty(globalThis, 'Temporal');
  }
});

test('timed authored values are bounded while derived occupied overflow fails only on the fresh path', () => {
  const raw = replace();
  for (const patch of [{ startAt: '2026-12-01T10:00:00Z' }, { startAt: '2026-12-01T10:00:00.000+00:00' }, { endAt: startAt },
    { endAt: Date.parse(startAt) + 31 * 86_400_000 + 1 }, { timeZone: '+00:00' }, { bufferBeforeMinutes: -1 }, { bufferAfterMinutes: 1441 }]) {
    rejects(() => normalizeCalendarSeriesChildEditRequest({ ...raw, interval: { ...raw.interval, ...patch } }, context));
  }
  const request = normalizeCalendarSeriesChildEditRequest({ ...raw, interval: {
    ...raw.interval, startAt: 8_640_000_000_000_000 - 60_000, endAt: 8_640_000_000_000_000 } }, context);
  expect(replacement(request).interval.endAt).toBe('+275760-09-13T00:00:00.000Z');
  expect(normalizeCalendarSeriesChildEditRequest(request.intent, context)).toEqual(request);
  rejects(() => normalizeCalendarSeriesChildReplacementCandidate(replacement(request), limits));
});

test('fresh replace derives the real interval, preserves explicit clears, and can enforce tighter current caps', () => {
  const raw = replace(), request = normalizeCalendarSeriesChildEditRequest(raw, context), intent = replacement(request);
  const admitted = normalizeCalendarSeriesChildReplacementCandidate(intent, limits);
  expect(admitted).toEqual({ booking: { resourceIds: ['chair', 'room'], appointmentType: raw.template.appointmentType, visit: raw.template.visit,
    interval: { startAt, endAt, startMs: Date.parse(startAt), endMs: Date.parse(endAt), timeZone: 'UTC', bufferBeforeMinutes: 5, bufferAfterMinutes: 10,
      occupiedStartMs: Date.parse(startAt) - 5 * 60_000, occupiedEndMs: Date.parse(endAt) + 10 * 60_000 } },
  title: raw.template.title, participants: intent.template.participants });
  for (const value of [admitted, admitted.booking, admitted.booking.interval, admitted.booking.resourceIds,
    admitted.booking.appointmentType, admitted.booking.visit, admitted.participants]) expect(Object.isFrozen(value)).toBe(true);
  rejects(() => normalizeCalendarSeriesChildReplacementCandidate(intent, { ...limits, maxResources: 1 }));
  rejects(() => normalizeCalendarSeriesChildReplacementCandidate(intent, { ...limits, maxParticipants: 1 }));
  rejects(() => normalizeCalendarSeriesChildReplacementCandidate(intent, { ...limits, maxParticipants: 101 }), 'CALENDAR_CONFIG_INVALID');
  expect(normalizeCalendarSeriesChildEditRequest(raw, context)).toEqual(request);
  const clear = replacement(normalizeCalendarSeriesChildEditRequest({ ...raw, template: {
    ...raw.template, appointmentType: null, visit: null, participants: [] } }, context));
  expect(clear.template).toMatchObject({ appointmentType: null, visit: null, participants: [] });
  const unbound = normalizeCalendarSeriesChildReplacementCandidate(clear, limits);
  expect(unbound.booking).not.toHaveProperty('appointmentType'); expect(unbound.booking).not.toHaveProperty('visit');
  expect(unbound.participants).toEqual([]);
});
