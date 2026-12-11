/** Browser-safe visit progress. No diagnosis, free-form history or patient details. */
export const calendarVisitStages = ['scheduled', 'checked-in', 'waiting', 'triage', 'in-session'] as const;
export const calendarWaitingRooms = ['none', 'office', 'virtual'] as const;
export const calendarAttention = ['none', 'needs-review', 'missing-details', 'running-late'] as const;
export interface CalendarClinicalInput {
  readonly stage: typeof calendarVisitStages[number];
  readonly waitingRoom: typeof calendarWaitingRooms[number];
  readonly attention: typeof calendarAttention[number];
  readonly reason?: string;
  readonly policyRevision: number;
}
export interface CalendarClinicalView extends Omit<CalendarClinicalInput, 'reason' | 'policyRevision'> {
  readonly arrivedAt: string | null;
  readonly reason: string | null;
}
export interface CalendarClinicalTransitions {
  readonly stages: readonly CalendarClinicalInput['stage'][];
  readonly waitingRooms: readonly CalendarClinicalInput['waitingRoom'][];
  readonly attention: readonly CalendarClinicalInput['attention'][];
  readonly requiresReason: boolean;
}
