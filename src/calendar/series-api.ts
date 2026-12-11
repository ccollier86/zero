import type { CalendarReadOptions, CalendarRequestOptions } from './contracts';
import type { CalendarTimedSeriesAuthoring } from './series-authoring';
import type { CalendarSeriesChildEditIntent } from './series-child-edit-intent';
import type { CalendarSeriesChildEditReceipt } from './series-child-edit-writer';
import type { CalendarSeriesChangeReview, CalendarSeriesChangeSelection } from './series-change-contracts';
import type { CalendarSeriesPlanStatus, CalendarTimedSeriesSourceView } from './series-read-model';

export type { CalendarTimedSeriesAuthoring, CalendarSeriesChildEditIntent, CalendarSeriesChildEditReceipt, CalendarSeriesChangeReview, CalendarSeriesChangeSelection,
  CalendarSeriesPlanStatus, CalendarTimedSeriesSourceView };
export type { CalendarTimedSeriesTemplate } from './series-authoring';
export type { CalendarRecurrenceRule, CalendarRecurrenceEnd, CalendarTimedRecurrenceSource } from './recurrence-engine';
import type { CalendarSeriesHorizonReviewForAuthority } from './series-horizon-review-service';
import type { CalendarSeriesHorizonStopForAuthority } from './series-horizon-stop-service';
import type { CalendarSeriesHorizonRedriveForAuthority } from './series-horizon-redrive-service';
export type { CalendarSeriesHorizonReview } from './series-horizon-review-service';
export type { CalendarSeriesHorizonStopReceipt } from './series-horizon-cutoff';
export type { CalendarSeriesHorizonStopStatus, CalendarSeriesHorizonStopRecovery } from './series-horizon-stop-service';
export type { CalendarSeriesHorizonRedriveIntent, CalendarSeriesHorizonRedriveReceipt } from './series-horizon-redrive-store';

/** Manager-only extension controls. Stopping a run never cancels a booked appointment. */
export interface CalendarHorizons {
  readonly get: CalendarSeriesHorizonReviewForAuthority['get'];
  readonly stop: CalendarSeriesHorizonStopForAuthority['stop'];
  readonly status: NonNullable<CalendarSeriesHorizonStopForAuthority['status']>;
  readonly reconcile: CalendarSeriesHorizonStopForAuthority['reconcile'];
  readonly stopReceipt: CalendarSeriesHorizonStopForAuthority['receipts']['get'];
  readonly redrive: CalendarSeriesHorizonRedriveForAuthority['accept'];
  readonly redriveReceipt: CalendarSeriesHorizonRedriveForAuthority['receipts']['get'];
}

export interface CalendarSeries {
  readonly horizons?: CalendarHorizons;
  /** A plan receipt is not a booking. Only published occurrences hold resources. */
  create(input: CalendarTimedSeriesAuthoring, options: CalendarRequestOptions): Promise<CalendarSeriesPlanStatus>;
  /** Inspect the selected unstarted occurrences without changing a publication. */
  reviewChange(selection: CalendarSeriesChangeSelection, options?: CalendarReadOptions): Promise<CalendarSeriesChangeReview>;
  /** Propose a successor for exactly the reviewed cut. Reconcile via receipt(originalKey). */
  change(review: CalendarSeriesChangeReview, series: CalendarTimedSeriesAuthoring, options: CalendarRequestOptions): Promise<CalendarSeriesPlanStatus>;
  receipt(key: string, options?: CalendarReadOptions): Promise<CalendarSeriesPlanStatus | null>;
  get(id: string, options?: CalendarReadOptions): Promise<CalendarTimedSeriesSourceView>;
  editOne(intent: CalendarSeriesChildEditIntent, options: CalendarRequestOptions): Promise<CalendarSeriesChildEditReceipt>;
  reconcile(intent: CalendarSeriesChildEditIntent, options: CalendarRequestOptions): Promise<CalendarSeriesChildEditReceipt | null>;
}
