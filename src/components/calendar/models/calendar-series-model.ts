import type { CalendarAppointmentInput, CalendarAppointmentView, CalendarParticipantReference } from '../../../calendar/contracts';
import type { CalendarTimedSeriesAuthoring } from '../../../calendar/series-authoring';
import type { CalendarSeriesChildEditIntent } from '../../../calendar/series-child-edit-intent';
import type { CalendarSeriesChildEditReceipt } from '../../../calendar/series-child-edit-writer';
import type { CalendarSeriesPlanStatus } from '../../../calendar/series-read-model';
import type { CalendarSeriesChangeReview, CalendarSeriesChangeSelection } from '../../../calendar/series-change-contracts';
import type { RepeatRule } from './recurrence-model';
import { calendarZonedParts } from './calendar-workspace-model';
import { calendarClock } from './calendar-management-model';

export type CalendarSeriesAttempt = { key: string; kind: 'create' } | { key: string; kind: 'edit'; intent: CalendarSeriesChildEditIntent }
  | { key: string; kind: 'change'; previous: string };
export type CalendarSeriesReplacement = { review: CalendarSeriesChangeReview; source: CalendarTimedSeriesAuthoring };

/** The nominal cut is a local series fact, never the UTC start of a moved exception. */
export function calendarSeriesCut(review: CalendarSeriesChangeReview, selection: CalendarSeriesChangeSelection) {
  const actual = review.selection;
  if (actual.seriesId !== selection.seriesId || actual.scope !== selection.scope || actual.appointmentId !== selection.appointmentId
    || actual.exceptions !== selection.exceptions || !Number.isSafeInteger(review.affected) || review.affected < 1
    || !Number.isSafeInteger(review.exceptions) || review.exceptions < 0 || review.exceptions > review.affected
    || !/^[a-f0-9]{64}$/.test(review.manifest)) return null;
  return /^timed-v1:(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3})$/.exec(review.nominalKey)?.[1] ?? null;
}
export function calendarSeriesAuthoring(input: CalendarAppointmentInput, rule: RepeatRule, fold: 'earlier' | 'later'): CalendarTimedSeriesAuthoring {
  const start = calendarZonedParts(input.startAt, input.timeZone);
  return { kind: 'timed-series-v1', recurrence: { kind: 'timed-local-v1', timeZone: input.timeZone, rule, fold,
    localStart: start.date + 'T' + calendarClock(start.minute) + ':00.000',
    durationMilliseconds: Date.parse(input.endAt) - Date.parse(input.startAt) },
    template: { title: input.title, resourceIds: input.resourceIds, participants: input.participants ?? [],
      bufferBeforeMinutes: input.bufferBeforeMinutes ?? 0, bufferAfterMinutes: input.bufferAfterMinutes ?? 0,
      appointmentType: input.appointmentType ?? null, visit: input.visit ?? null } };
}

export function calendarOccurrenceIntent(record: CalendarAppointmentView, draft: { title: string; startAt: string; endAt: string; cancel: boolean; reason: string },
  participants: readonly CalendarParticipantReference[] | null): CalendarSeriesChildEditIntent | null {
  if (!record.series || record.interval || record.status === 'cancelled') return null;
  const target = { appointmentId: record.id, expectedChildRevision: record.revision };
  const reason = draft.reason.trim();
  if (draft.cancel) return { ...target, operation: 'cancel', ...(reason ? { reason } : {}) };
  if (!participants) return null;
  const { appointmentType, visit } = record;
  return { ...target, operation: 'replace', template: { title: draft.title.trim(), resourceIds: record.resourceIds, participants,
    appointmentType: appointmentType ? { id: appointmentType.id, revision: appointmentType.revision } : null,
    visit: visit?.mode === 'in-person' ? { mode: visit.mode, location: { id: visit.location.id, revision: visit.location.revision } } : visit ?? null },
    interval: { kind: 'timed-v1', timeZone: record.timeZone, startAt: draft.startAt, endAt: draft.endAt,
      bufferBeforeMinutes: record.bufferBeforeMinutes, bufferAfterMinutes: record.bufferAfterMinutes } };
}

export function calendarSeriesResult(attempt: CalendarSeriesAttempt, proof: CalendarSeriesPlanStatus | CalendarSeriesChildEditReceipt | null) {
  if (!proof) return null;
  if (attempt.kind === 'edit') {
    const { intent } = attempt;
    return 'requestId' in proof && proof.requestId === attempt.key && proof.id === intent.appointmentId && proof.revision === intent.expectedChildRevision + 1
      && proof.operation === (intent.operation === 'replace' ? 'series.child.replaced' : 'series.child.cancelled') ? 'edited' : null;
  }
  if (!('acceptance' in proof) || proof.acceptance.requestId !== attempt.key || proof.acceptance.operation !== 'series.plan.accepted'
    || proof.acceptance.controlRevision !== 1 || !proof.acceptance.seriesId) return null;
  if (attempt.kind === 'change' && proof.acceptance.seriesId === attempt.previous) return null;
  if (proof.state === 'published' && proof.publication?.operation !== 'series.publication.applied') return null;
  return proof.state;
}
