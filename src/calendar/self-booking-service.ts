/** This layer is the sole owner of bearer material. The broker sees only
 * digests, exact owner-bound intent, and a freshly derived recipient. */
import { serviceDataScopeKey, trustedSystemServiceDataScope, type ServiceDataScope } from '../auth/service-data-scope';
import { admitCalendarRequest, type CalendarAuthority } from './authority';
import { calendarBookingInvitationTokenDigest, issueCalendarBookingInvitation, type CalendarBookingInvitationIssue,
  type CalendarBookingInvitationOwner } from './booking-invitation-proof';
import type { ResolvedCalendarConfig } from './config';
import type { CalendarReadOptions, CalendarRequestOptions } from './contracts';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import type { CalendarParticipantDirectory } from './participants-directory';
import type { CalendarBookingPolicy } from './self-booking-config';
import type { CalendarBookingRecipient, CalendarBookingReview, CalendarSelfBooking } from './self-booking-contracts';
import { invitationBinding, type BookingAction, type BookingFrame, type InvitationProof, type InvitationTarget } from './self-booking-model';
import { normalizeCalendarInstant } from './time';
import { calendarHash, calendarInteger, calendarKey, calendarRecord, calendarText, calendarValue } from './validation';

export interface CalendarSelfBookingBroker {
  selfBooking<T>(scope: ServiceDataScope, kind: 'command' | 'query', prepare: (owner: CalendarBookingInvitationOwner) => object,
    guard: () => void, signal: AbortSignal, finalCommitGuard?: () => void): Promise<T>;
}
export type PublicBookingMethod = 'offers' | 'confirm' | 'status' | 'rsvp';
type Method = keyof CalendarSelfBooking | PublicBookingMethod;
export interface PublicBookingService {
  readonly origin: string;
  submit(method: PublicBookingMethod, token: unknown, input: unknown, options: unknown): Promise<unknown>;
}
function bad(): never { throw new CalendarError('CALENDAR_INPUT_INVALID'); }
function unavailable(): never { throw new CalendarError('CALENDAR_NOT_FOUND'); }
function denied(): never { throw new CalendarError('CALENDAR_FORBIDDEN'); }
function recipient(value: unknown): CalendarBookingRecipient {
  const r = calendarRecord(value);
  if (r.kind === 'guardian-user') return { kind: r.kind, userId: calendarKey(calendarRecord(r, ['kind', 'userId']).userId) };
  if (r.kind === 'approved-guest') {
    const reference = calendarKey(calendarRecord(r, ['kind', 'reference']).reference, 64);
    if (!/^[a-f0-9]{64}$/.test(reference)) bad();
    return { kind: r.kind, reference };
  }
  return bad();
}
const fields: Record<Method, readonly string[]> = {
  offers: ['intakeId', 'from', 'provider'], status: ['intakeId', 'requestId'], confirm: ['intakeId', 'slot', 'consent'],
  issue: ['intakeId', 'recipient', 'verifiedContact', 'ttlSeconds', 'appointment'], revoke: ['invitationId'],
  decide: ['reviewId', 'decision'], pending: [], responses: ['appointmentId'], rsvp: ['intakeId', 'answer'],
};
export class CalendarSelfBookingService {
  private minute = -1;
  private readonly usage = new Map<string, number>();
  constructor(private readonly broker: Partial<CalendarSelfBookingBroker>, private readonly config: ResolvedCalendarConfig,
    private readonly closing: AbortSignal, private readonly directory: CalendarParticipantDirectory | undefined,
    private readonly track: <T>(task: Promise<T>) => Promise<T>) {}

  forAuthority(authority: CalendarAuthority): CalendarSelfBooking {
    const call = <T>(method: Method, input: unknown, options?: CalendarReadOptions | CalendarRequestOptions): Promise<T> =>
      this.track(this.perform(authority, method, input, options ?? {})) as Promise<T>;
    return Object.freeze<CalendarSelfBooking>({
      offers: (input, opts) => call('offers', input, opts), confirm: (input, opts) => call('confirm', input, opts),
      status: (input, opts) => call('status', input, opts), issue: (input, opts) => call('issue', input, opts),
      revoke: (input, opts) => call('revoke', input, opts), pending: opts => call('pending', {}, opts),
      decide: (input, opts) => call('decide', input, opts), responses: (input, opts) => call('responses', input, opts),
    });
  }
  publicBooking(): PublicBookingService | undefined {
    const origin = this.config.selfBooking && this.config.selfBooking.publicOrigin;
    return origin ? Object.freeze<PublicBookingService>({ origin,
      submit: (method, token, input, opts) => this.track(this.perform(undefined, method, input, opts, token)) }) : undefined;
  }
  private limit(key: string, max: number) {
    const minute = Math.floor(calendarNow() / 60000);
    if (minute !== this.minute) { this.minute = minute; this.usage.clear(); }
    const count = this.usage.get(key) ?? 0;
    if (count >= max || !count && this.usage.size >= 4096) throw new CalendarError('CALENDAR_CAPACITY');
    this.usage.set(key, count + 1);
  }
  private async perform(request: CalendarAuthority | undefined, method: Method, raw: unknown, supplied: unknown, token?: unknown) {
    this.closing.throwIfAborted();
    const { selfBooking, timezone: timeZone } = this.config;
    if (!selfBooking || !timeZone || !this.broker.selfBooking || !this.directory) throw new CalendarError('CALENDAR_NOT_READY');
    const change = ['issue', 'revoke', 'confirm', 'rsvp', 'decide'].includes(method);
    const opts = calendarRecord(supplied, change ? ['signal', 'idempotencyKey'] : ['signal']);
    const requestId = change ? calendarKey(opts.idempotencyKey) : '';
    const body = calendarRecord(calendarValue(raw), fields[method]);
    const suppliedSignal = opts.signal;
    if (suppliedSignal !== undefined && !(suppliedSignal instanceof AbortSignal)) return bad();
    const findPolicy = (id: unknown) => {
      const key = calendarKey(id, 64);
      return selfBooking.intakes.find(p => p.id === key) ?? unavailable();
    };
    let policy: CalendarBookingPolicy | undefined = fields[method].includes('intakeId') ? findPolicy(body.intakeId) : undefined;
    if (!request) this.limit('public', 600);
    const tokenDigest = !request ? calendarBookingInvitationTokenDigest(token) ?? unavailable() : undefined;
    if (!request && (!policy || !selfBooking.publicOrigin || !['offers', 'confirm', 'status', 'rsvp'].includes(method))) return unavailable();
    const authority = request ? await admitCalendarRequest(request, this.config, this.closing, suppliedSignal) : undefined;
    const signal = authority?.signal ?? AbortSignal.any([this.closing, ...(suppliedSignal ? [suppliedSignal] : [])]);
    const scope = authority?.scope ?? trustedSystemServiceDataScope(policy?.tenantId ? { scopeKind: 'tenant', tenantId: policy.tenantId } : { scopeKind: 'application' });
    const guard = () => {
      signal.throwIfAborted(); authority?.guard();
      if (policy && (policy.tenantId ? 'tenant:' + policy.tenantId : 'application') !== serviceDataScopeKey(scope)) denied();
    };
    guard();
    const actor = authority?.actor;
    const staff = ['issue', 'revoke', 'pending', 'decide', 'responses'].includes(method);
    if (staff && !actor?.manageAll || !staff && actor && !policy?.identities.includes('member')) return denied();
    this.limit(calendarHash([serviceDataScopeKey(scope), actor?.userId ?? tokenDigest]), staff ? 120 : 30);
    let proof: InvitationProof | undefined, subject: CalendarBookingRecipient | undefined, expires = Infinity;
    const final = () => {
      guard();
      if (calendarNow() >= expires) unavailable();
      if (subject?.kind === 'guardian-user') this.directory!.assertBindable(scope, [subject]);
    };
    const frame = (action: BookingAction): BookingFrame => ({ action, timeZone, ...(policy ? { policy } : {}),
      ...(actor ? { actor } : {}), ...(proof ? { proof } : {}) });
    const query = <T>(action: BookingAction) => this.broker.selfBooking!<T>(scope, 'query', () => frame(action), guard, signal);
    if (tokenDigest) {
      proof = await query<InvitationProof>({ kind: 'lookup', tokenDigest });
      guard();
      if (proof.tokenDigest !== tokenDigest) return unavailable();
      expires = proof.expiresMs;
      subject = proof.recipient;
    } else if (!staff && actor) subject = { kind: 'guardian-user', userId: actor.userId };
    let minted: CalendarBookingInvitationIssue | undefined;
    let action: BookingAction | ((owner: CalendarBookingInvitationOwner) => BookingAction);
    switch (method) {
      case 'pending': action = { kind: method }; break;
      case 'responses': action = { kind: method, appointmentId: calendarKey(body.appointmentId) }; break;
      case 'offers': action = { kind: method, search: { intakeId: policy!.id, from: normalizeCalendarInstant(body.from),
        ...(body.provider === undefined ? {} : { provider: calendarKey(body.provider, 48) }) } }; break;
      case 'status': action = { kind: method, requestId: calendarKey(body.requestId) }; break;
      case 'confirm': {
        const slot = calendarText(body.slot, 128);
        if (body.consent !== true || !/^s1\.\d{1,16}\.\d{1,16}\.[0-8]\.[a-zA-Z0-9_-]{43}$/.test(slot)) return bad();
        action = { kind: method, requestId, slot, consent: true };
        break;
      }
      case 'rsvp': {
        if (!proof?.appointment || body.answer !== 'accepted' && body.answer !== 'declined') return bad();
        action = { kind: method, requestId, answer: body.answer };
        break;
      }
      case 'issue': {
        if (body.verifiedContact !== true) return bad();
        const ttlSeconds = calendarInteger(body.ttlSeconds, 60, 604800);
        const appointment = body.appointment === undefined ? undefined : calendarRecord(body.appointment, ['id', 'revision']);
        subject = recipient(body.recipient);
        const target: InvitationTarget = { recipient: subject, issuerId: actor!.userId,
          ...(appointment ? { appointment: { id: calendarKey(appointment.id), revision: calendarInteger(appointment.revision, 1) } } : {}) };
        action = owner => {
          const now = calendarNow();
          minted = issueCalendarBookingInvitation(invitationBinding(owner, policy!, target), now, now + ttlSeconds * 1000);
          return { kind: 'issue', target, requestId, record: minted.record, ttlSeconds };
        };
        break;
      }
      case 'revoke': action = { kind: method, requestId, invitationId: calendarKey(body.invitationId, 48) }; break;
      case 'decide': {
        if (body.decision !== 'approve' && body.decision !== 'reject') return bad();
        const reviewId = calendarKey(body.reviewId), review = await query<CalendarBookingReview>({ kind: 'review', reviewId });
        guard();
        if (body.decision === 'approve') { policy = findPolicy(review.intakeId); subject = review.recipient; }
        action = { kind: method, requestId, reviewId, decision: body.decision, recipient: review.recipient };
        break;
      }
      default: return bad();
    }
    final();
    const result = await this.broker.selfBooking<unknown>(scope, change ? 'command' : 'query',
      owner => frame(typeof action === 'function' ? action(owner) : action), guard, signal, final);
    try {
      await authority?.confirm(); final();
      if (method === 'pending') {
        const reviews = result as readonly CalendarBookingReview[];
        const refs = new Map(reviews.flatMap(row => row.recipient.kind === 'guardian-user' ? [[row.recipient.userId, row.recipient] as const] : []));
        const names = new Map(refs.size ? this.directory.resolve(scope, [...refs.values()]).map(view =>
          [view.ref.userId, view.availability === 'available' ? view.name : 'Unavailable account'] as const) : []);
        guard();
        return reviews.map(row => ({ ...row, recipientLabel: row.recipient.kind === 'approved-guest' ? 'Approved guest'
          : names.get(row.recipient.userId) ?? 'Unavailable account' }));
      }
      if (!change) return result;
      const accepted = calendarRecord(result);
      if (accepted.requestId !== requestId) throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
      if (method === 'issue') return { ...accepted, token: minted && minted.record.id === accepted.invitationId ? minted.takeDeliveryToken() : null };
      return accepted;
    } catch (cause) {
      if (change) throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
      throw cause;
    }
  }
}
