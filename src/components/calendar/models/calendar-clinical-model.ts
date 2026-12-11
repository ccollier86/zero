import type { CalendarClinicalInput } from '../../../calendar/clinical-contracts';
import type { CalendarAppointmentTransitions, CalendarAppointmentView } from '../../../calendar/contracts';
import { isEnded } from './appointment-presentation';

export function calendarClinicalCurrent(record: CalendarAppointmentView, base: CalendarAppointmentTransitions, current: CalendarAppointmentTransitions | null) {
  const status = record.lifecycle?.status ?? record.status;
  return !!current?.clinical && !!base.clinical && !record.series && !isEnded(status)
    && current.id === record.id && base.id === record.id && current.status === status && base.status === status
    && current.revision === record.revision && base.revision === record.revision && base.policyRevision === current.policyRevision
    && current.clinical.requiresReason === base.clinical.requiresReason
    && (['stages', 'attention', 'waitingRooms'] as const).every(key => current.clinical![key].join(':') === base.clinical![key].join(':'));
}

export function calendarClinicalRooms(record: CalendarAppointmentView, policy: CalendarAppointmentTransitions) {
  return policy.clinical?.waitingRooms.filter(room => room === 'office' && record.visit?.mode === 'in-person' || room === 'virtual' && record.visit?.mode === 'video') ?? [];
}

export function calendarClinicalError(record: CalendarAppointmentView, policy: CalendarAppointmentTransitions, draft: CalendarClinicalInput): string | null {
  const rules = policy.clinical;
  if (!rules || draft.policyRevision !== policy.policyRevision || !rules.stages.includes(draft.stage)
    || !rules.attention.includes(draft.attention)) return 'Choose a currently permitted stage and attention flag.';
  if (draft.stage === 'waiting' ? !calendarClinicalRooms(record, policy).includes(draft.waitingRoom) : draft.waitingRoom !== 'none') return 'Choose a permitted lobby for this visit.';
  const reason = draft.reason ?? '';
  if (rules.requiresReason && !reason.trim() || reason.length > 1024 || /[\u0000-\u001f\u007f]/.test(reason)) return 'Enter a valid reason, up to 1,024 characters.';
  return null;
}
