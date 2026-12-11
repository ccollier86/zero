import { expect, test } from 'bun:test';
import type { CalendarAppointmentTransitions, CalendarAppointmentView, CalendarBlockView } from '../../../calendar/contracts';
import { calendarClinicalCurrent, calendarClinicalError, calendarClinicalRooms } from './calendar-clinical-model';
import { calendarHoursError, calendarSelectSite, calendarUtcField } from './calendar-management-model';
import { calendarOccurrenceIntent, calendarSeriesAuthoring, calendarSeriesResult } from './calendar-series-model';
import { calendarPendingReceiptMatches, projectCalendarAppointments, projectCalendarBlocks } from './calendar-workspace-model';

const visit: CalendarAppointmentView = { id: 'visit', revision: 4, title: 'Synthetic event', timeZone: 'UTC', createdBy: 'staff', resourceIds: ['r'],
  startAt: '2031-01-02T12:00:00.000Z', endAt: '2031-01-02T12:37:00.000Z', status: 'confirmed', bufferBeforeMinutes: 2, bufferAfterMinutes: 3,
  visit: { mode: 'video' }, clinical: { stage: 'waiting', attention: 'running-late', waitingRoom: 'virtual', arrivedAt: '2031-01-02T11:58:00.000Z', reason: 'Private reason' } };
const policy: CalendarAppointmentTransitions = { id: visit.id, revision: visit.revision, status: 'confirmed', policyRevision: 2, allowed: [],
  clinical: { stages: ['scheduled', 'waiting'], attention: ['none', 'running-late'], waitingRooms: ['office', 'virtual', 'none'], requiresReason: true } };

test('clinical actions require current progress policy, supported waiting room, and the required reason', () => {
  const draft = { stage: 'waiting', waitingRoom: 'virtual', attention: 'running-late', reason: 'reviewed', policyRevision: 2 } as const;
  expect(calendarClinicalCurrent(visit, policy, policy)).toBe(true);
  expect(calendarClinicalCurrent(visit, policy, { ...policy, revision: 5 })).toBe(false);
  expect(calendarClinicalCurrent(visit, policy, { ...policy, policyRevision: 3 })).toBe(false);
  expect(calendarClinicalRooms(visit, policy)).toEqual(['virtual']);
  expect(calendarClinicalRooms({ ...visit, visit: { mode: 'phone' } }, policy)).toEqual([]);
  expect(calendarClinicalError(visit, policy, draft)).toBeNull();
  for (const change of [{ reason: '   ' }, { stage: 'scheduled' }, { waitingRoom: 'office' }, { attention: 'needs-review' }, { policyRevision: 1 }] as const) {
    expect(calendarClinicalError(visit, policy, { ...draft, ...change })).toBeTruthy();
  }
});

test('projection preserves clinical attention but not private reasons; a block cannot shadow an appointment ID', () => {
  const slot: CalendarBlockView = { id: 'visit', revision: 1, createdBy: 'staff', status: 'active', startAt: visit.startAt, endAt: visit.endAt,
    timeZone: 'UTC', title: 'Block', resourceIds: visit.resourceIds };
  const appointment = projectCalendarAppointments([visit], ['r'], ['2031-01-02'], 'UTC', 'day').events[0]!;
  const blocks = projectCalendarBlocks([slot, { ...slot, status: 'cancelled' }], ['r'], ['2031-01-02'], 'UTC', 'day');
  expect(appointment).toMatchObject({ kind: 'appointment', visit: { stage: 'waiting', waitingRoom: 'virtual' }, appearance: { attention: 'running-late' } });
  expect(JSON.stringify(appointment)).not.toContain('Private reason');
  expect(blocks.events).toHaveLength(1);
  expect(blocks.events[0]?.kind).toBe('block');
  expect(blocks.sourceByEventId.has(appointment.id)).toBe(false);
});

test('UTC fields preserve precision and policy changes cannot silently broaden coverage', () => {
  expect(calendarUtcField('2031-01-02T12:34:56.012')).toBe('2031-01-02T12:34:56.012Z');
  expect(calendarUtcField('2031-02-29T12:34')).toBe('');
  expect(calendarUtcField('2031-01-01T12:34+01:00')).toBe('');
  expect(calendarHoursError({ kind: 'explicit-utc-v1', mode: 'windows', windows: [{ startAt: visit.endAt, endAt: visit.startAt }] })).toBeTruthy();
  expect(calendarSelectSite({ kind: 'effective-utc-v1', assignments: [] }, 'north', true))
    .toEqual({ kind: 'effective-utc-v1', assignments: [{ locationId: 'north', windows: [] }] });
});

test('staff receipts require precise generations and original identity', () => {
  const request = { key: 'request', operation: 'resource.created' } as const;
  const receipt = { requestId: request.key, id: 'r', operation: request.operation, revision: 1, changed: true };
  expect(calendarPendingReceiptMatches(request, receipt)).toBe(true);
  expect(calendarPendingReceiptMatches(request, { ...receipt, revision: 2 })).toBe(false);
  expect(calendarPendingReceiptMatches(request, { ...receipt, changed: false })).toBe(false);
  expect(calendarPendingReceiptMatches(request, { ...receipt, requestId: 'different' })).toBe(false);
});

test('series authoring preserves exact local start, duration and occurrence assignments; only matching proof settles', () => {
  const rule = { frequency: 'daily', interval: 1, end: { kind: 'after', count: 3 } } as const;
  const authoring = calendarSeriesAuthoring({ ...visit, timeZone: 'America/New_York' }, rule, 'later');
  expect(authoring.recurrence).toMatchObject({ localStart: '2031-01-02T07:00:00.000', fold: 'later', durationMilliseconds: 37 * 60_000 });
  const child = { ...visit, series: { kind: 'series-child-v1', seriesId: 'series', logicalSegmentId: 'segment', nominalKey: 'day-1',
    sourceGeneration: 1, exceptionRevision: 0, editPolicy: 'canonical-series-action' } } as const;
  const draft = { ...visit, cancel: false, reason: '' };
  expect(calendarOccurrenceIntent(child, draft, null)).toBeNull();
  expect(calendarOccurrenceIntent(child, draft, [])).toMatchObject({
    operation: 'replace', expectedChildRevision: 4, template: { resourceIds: ['r'], participants: [], visit: { mode: 'video' } },
    interval: { bufferBeforeMinutes: 2, bufferAfterMinutes: 3, startAt: visit.startAt, endAt: visit.endAt },
  });
  const intent = calendarOccurrenceIntent(child, { ...draft, cancel: true }, null)!;
  const edit = { kind: 'edit', key: 'edit', intent } as const;
  const receipt = { operation: 'series.child.cancelled', requestId: 'edit', id: visit.id, revision: 5 } as const;
  expect(calendarSeriesResult(edit, receipt)).toBe('edited');
  expect(calendarSeriesResult(edit, { ...receipt, revision: 6 })).toBeNull();
  const create = { kind: 'create', key: 'plan' } as const;
  const plan = { state: 'preparing', acceptance: { operation: 'series.plan.accepted', requestId: 'plan', seriesId: 'series',
    controlRevision: 1, preparationId: 'preparation', basePublicationId: null }, blockedCode: null, publication: null } as const;
  expect(calendarSeriesResult(create, plan)).toBe('preparing');
  expect(calendarSeriesResult(create, { ...plan, state: 'published' })).toBeNull();
});
