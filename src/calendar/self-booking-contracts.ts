/** Visitor DTOs intentionally do not include user, resource, appointment or tenant IDs. */
import type { CalendarReadOptions, CalendarRequestOptions } from './contracts';

export type CalendarBookingMode = 'instant' | 'review-reserved' | 'review-unreserved';
export interface CalendarBookingSearch {
  readonly intakeId: string;
  /** Inclusive lower bound. The server rounds up to the next authorized step. */
  readonly from: string;
  /** An optional public provider alias, never a resource ID. */
  readonly provider?: string;
}
export interface CalendarBookingOffer {
  readonly slot: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly expiresAt: string;
}
export interface CalendarBookingOffers {
  readonly label: string;
  readonly timeZone: string;
  readonly mode: CalendarBookingMode;
  readonly providers: readonly { readonly alias: string; readonly label: string }[];
  readonly items: readonly CalendarBookingOffer[];
  readonly nextFrom: string | null;
}
export interface CalendarBookingSelection {
  readonly intakeId: string;
  readonly slot: string;
  readonly consent: true;
}
export interface CalendarBookingOutcome {
  readonly requestId: string;
  readonly status: 'confirmed' | 'pending-review' | 'rejected' | 'expired';
  readonly capacity: 'reserved' | 'unreserved' | 'released';
  readonly provider: { readonly alias: string; readonly label: string };
  readonly startAt: string;
  readonly endAt: string;
  readonly expiresAt: string | null;
}
export interface CalendarBookingReview extends CalendarBookingOutcome {
  readonly recipientLabel?: string;
  readonly reviewId: string;
  readonly intakeId: string;
  readonly recipient: CalendarBookingRecipient;
}
export type CalendarBookingRecipient = { readonly kind: 'guardian-user'; readonly userId: string }
  | { readonly kind: 'approved-guest'; /** Private opaque non-contact handle approved by the manager. */ readonly reference: string };
export interface CalendarBookingInvitationInput {
  readonly intakeId: string;
  readonly recipient: CalendarBookingRecipient;
  /** Manager attestation, never a flag offered to a visitor. */
  readonly verifiedContact: true;
  readonly ttlSeconds: number;
  /** RSVP only: exact current participant + appointment generation. */
  readonly appointment?: { readonly id: string; readonly revision: number };
}
export interface CalendarBookingInvitationResult {
  readonly requestId: string;
  readonly invitationId: string;
  /** Not recoverable after the first acknowledged dispatch. Revoke/reissue if delivery was lost. */
  readonly token: string | null;
  readonly expiresAt: string;
}
export interface CalendarBookingRsvp {
  readonly intakeId: string;
  readonly answer: 'accepted' | 'declined';
}
export interface CalendarBookingVisitor {
  offers(input: CalendarBookingSearch, options?: CalendarReadOptions): Promise<CalendarBookingOffers>;
  confirm(input: CalendarBookingSelection, options: CalendarRequestOptions): Promise<CalendarBookingOutcome>;
  status(input: { intakeId: string; requestId: string }, options?: CalendarReadOptions): Promise<CalendarBookingOutcome | null>;
}
/** A public client is permanently bound to one invitation. It has no staff facade. */
export interface CalendarPublicBooking extends CalendarBookingVisitor {
  rsvp(input: CalendarBookingRsvp, options: CalendarRequestOptions): Promise<{ requestId: string; answer: CalendarBookingRsvp['answer'] }>;
}
export interface CalendarSelfBooking extends CalendarBookingVisitor {
  issue(input: CalendarBookingInvitationInput, options: CalendarRequestOptions): Promise<CalendarBookingInvitationResult>;
  revoke(input: { invitationId: string }, options: CalendarRequestOptions): Promise<{ requestId: string; invitationId: string; state: 'revoked' }>;
  pending(options?: CalendarReadOptions): Promise<readonly CalendarBookingReview[]>;
  decide(input: { reviewId: string; decision: 'approve' | 'reject' }, options: CalendarRequestOptions): Promise<CalendarBookingOutcome>;
  responses(input: { appointmentId: string }, options?: CalendarReadOptions): Promise<readonly { userId: string; revision: number; answer: CalendarBookingRsvp['answer'] }[]>;
}
