import { calendarBookingInvitationBindingDigests, type CalendarBookingInvitationBinding, type CalendarBookingInvitationOwner,
  type CalendarBookingInvitationRecord } from './booking-invitation-proof';
import type { CalendarActor } from './contracts';
import type { CalendarBookingPolicy } from './self-booking-config';
import type { CalendarBookingInvitationInput, CalendarBookingRecipient, CalendarBookingSearch, CalendarBookingRsvp } from './self-booking-contracts';
import type { BookingChoice } from './self-booking-offers';
import { calendarHash } from './validation';

export interface InvitationTarget {
  readonly recipient: CalendarBookingRecipient;
  readonly issuerId: string;
  readonly appointment?: CalendarBookingInvitationInput['appointment'];
}
export interface InvitationProof extends InvitationTarget {
  readonly tokenDigest: string;
  readonly invitationId: string;
  readonly expiresMs: number;
}
export interface BookingRequest extends InvitationTarget {
  readonly requestId: string;
  readonly policyDigest: string;
  readonly choice: BookingChoice;
  readonly holdId?: string;
}
export type BookingAction =
  | { kind: 'lookup'; tokenDigest: string }
  | { kind: 'review'; reviewId: string }
  | { kind: 'pending' }
  | { kind: 'responses'; appointmentId: string }
  | { kind: 'status'; requestId: string }
  | { kind: 'offers'; search: CalendarBookingSearch }
  | { kind: 'confirm'; requestId: string; slot: string; consent: true }
  | { kind: 'rsvp'; requestId: string; answer: CalendarBookingRsvp['answer'] }
  | { kind: 'issue'; requestId: string; target: InvitationTarget; record: CalendarBookingInvitationRecord; ttlSeconds: number }
  | { kind: 'revoke'; requestId: string; invitationId: string }
  | { kind: 'decide'; requestId: string; reviewId: string; decision: 'approve' | 'reject'; recipient: CalendarBookingRecipient };
export interface BookingFrame {
  readonly actor?: CalendarActor;
  readonly proof?: InvitationProof;
  readonly policy?: CalendarBookingPolicy;
  readonly timeZone: string;
  readonly action: BookingAction;
}
export interface BookingPacket { readonly owner: CalendarBookingInvitationOwner; readonly input: BookingFrame }
export function recipientKey(owner: CalendarBookingInvitationOwner, recipient: CalendarBookingRecipient) {
  return calendarHash(['calendar.booking.recipient.v1', owner, recipient]);
}
export function invitationBinding(owner: CalendarBookingInvitationOwner, policy: CalendarBookingPolicy, target: InvitationTarget): CalendarBookingInvitationBinding {
  return { ...owner, intakeId: policy.id, policyRevision: policy.revision, appointmentType: policy.appointmentType,
    policyDigest: policy.policyDigest, resourceSetDigest: calendarHash([policy.providers, policy.requiredResourceIds]),
    recipientBinding: calendarHash(['calendar.booking.binding.v1', recipientKey(owner, target.recipient), target.issuerId, target.appointment ?? null]) };
}
export function invitationCurrentId(owner: CalendarBookingInvitationOwner, policy: CalendarBookingPolicy, target: InvitationTarget) {
  return calendarHash(['current', owner, target.appointment ? ['rsvp', target.appointment.id] : ['book', policy.id], target.recipient]);
}
export function invitationMatches(owner: CalendarBookingInvitationOwner, policy: CalendarBookingPolicy, target: InvitationTarget, digest: unknown) {
  return digest === calendarBookingInvitationBindingDigests(invitationBinding(owner, policy, target)).binding;
}
