/** Browser-safe core calendar entry. Private actor/runtime/storage ownership is not exposed here. */
export { useCalendarResources, useCalendarAppointment, useCalendarAppointments, useCalendarAppointmentDates, useCalendarLocations, useCalendarLocation, useCalendarResourceLocations, useCalendarResourceLocationPolicy, useCalendarVisitLocations } from '../../client/calendar-hooks';
export { useCalendarAppointmentTypes, useCalendarAppointmentType, useCalendarResourceTypes } from '../../client/calendar-hooks';
export { useCalendarLifecycle, useCalendarAppointmentTransitions } from '../../client/calendar-hooks';
export { useCalendarCapabilities } from '../../client/calendar-hooks';
export { useCalendarOverrideGrant, useCalendarResourceGrants } from '../../client/calendar-hooks';
export { useCalendarAvailabilityPolicy } from '../../client/calendar-hooks';
export { useCalendarParticipantDirectory, useCalendarAppointmentParticipants, useCalendarHoldParticipants } from '../../client/calendar-hooks';
export type { CalendarReadResult, UseCalendarAppointmentsResult } from '../../client/calendar-hooks';
export type { CalendarClient } from '../../client/calendar-client';
export { CalendarMutationError, CalendarReadError } from '../../client/calendar-mutation';
export type { CalendarOperationOutcome } from '../../client/calendar-mutation';
export type { CalendarResourceKind, CalendarResourceView, CalendarResourceInput, CalendarGrant, CalendarResourceGrantsView,
  CalendarCapabilities,
  CalendarAppointmentOverride, CalendarOverrideReview, CalendarOverrideGrantInput, CalendarOverrideGrantView,
  CalendarAppointmentRequestOptions, CalendarAppointmentControlOptions,
  CalendarAvailabilityPolicyInput, CalendarAvailabilityPolicyView, CalendarExplicitAvailabilityPolicyInput,
  CalendarWeeklyAvailabilityPolicyInput, CalendarWorkingHoursSnapshot,
  CalendarParticipantReference, CalendarParticipantView, CalendarParticipantDirectoryQuery, CalendarParticipantDirectoryPage, CalendarParticipantsView,
  CalendarVisitMode, CalendarVisitInput, CalendarVisitSnapshot, CalendarLocationReference, CalendarLocationSnapshot, CalendarVisitLocationQuery,
  CalendarAppointmentStatus, CalendarAppointmentLifecycle, CalendarAppointmentTransitionInput, CalendarAppointmentTransitions,
  CalendarLifecyclePolicyInput, CalendarLifecyclePolicy, CalendarCancellationOptions,
  CalendarAppointmentTypeReference, CalendarAppointmentTypeSnapshot, CalendarAppointmentTypeInput, CalendarAppointmentTypeReplacement,
  CalendarAppointmentTypeView, CalendarAppointmentTypePageQuery, CalendarAppointmentTypePage, CalendarResourceTypesInput, CalendarResourceTypesView,
  CalendarLocationInput, CalendarLocationReplacement, CalendarLocationView, CalendarLocationPageQuery, CalendarLocationPage, CalendarResourceLocationsView,
  CalendarResourceLocationPolicyInput, CalendarResourceLocationPolicyView, CalendarResourceLocationPolicyAssignment, CalendarResourceLocationPolicyWindow,
  CalendarAppointmentView, CalendarAppointmentInput, CalendarRescheduleInput, CalendarCommandReceipt,
  CalendarAppointmentCreateInput, CalendarExplicitAppointmentInput, CalendarAppointmentIntervalInput, CalendarAppointmentUpdateInput,
  CalendarAllDayAppointmentInterval, CalendarExplicitTimedAppointmentInterval, CalendarDateRangeQuery,
  CalendarAvailabilityWindow, CalendarAvailabilityInput, CalendarAvailabilityView,
  CalendarBlockView, CalendarBlockInput, CalendarBlockRescheduleInput, CalendarBlockPage,
  CalendarHoldView, CalendarHoldInput, CalendarHoldConfirmationInput, CalendarHoldPage,
  CalendarRangeQuery, CalendarRequestOptions, CalendarControlOptions, CalendarReadOptions,
  CalendarResourcePageQuery, CalendarResourcePage, CalendarAppointmentPage, CalendarBusyPage,
  CalendarWatchUpdate, CalendarWatchOptions, ScopedCalendar } from '../../../calendar/contracts';
export { useCalendarBlocks } from '../../client/calendar-hooks';

export type * from '../../../calendar/clinical-contracts';
export type * from '../../../calendar/operations-contracts';
export type * from '../../../calendar/self-booking-contracts';
export { createCalendarPublicBookingClient } from '../../client/self-booking-client';
export type * from '../../../calendar/series-api';
