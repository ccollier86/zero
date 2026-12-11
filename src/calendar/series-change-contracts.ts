export interface CalendarSeriesChangeSelection {
  readonly seriesId: string;
  readonly scope: 'following' | 'unstarted';
  /** A selected, unstarted occurrence. For 'unstarted' omit this field. */
  readonly appointmentId?: string;
  readonly exceptions: 'reject' | 'replace';
}
export interface CalendarSeriesChangeReview {
  readonly selection: CalendarSeriesChangeSelection;
  readonly nominalKey: string;
  readonly affected: number;
  readonly exceptions: number;
  readonly manifest: string;
}
