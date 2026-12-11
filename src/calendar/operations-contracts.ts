/** Manager-only Calendar facts. No Jobs identity, transport key, participant or source contract. */
import type { CalendarReadOptions } from './contracts';
import type { CalendarIntegrationPolicySelection } from './integration-controller';
import type { CalendarIntegrationInspection, CalendarIntegrationRetainedBudget } from './integration-inspection-model';
import type { CalendarIntegrationOperatorRule } from './integration-operator';
import type { CalendarIntegrationOperatorRequestReceipt } from './integration-operator-request-model';

export type CalendarOperationsSelection = CalendarIntegrationPolicySelection;
export type CalendarOperationsReceipt = CalendarIntegrationOperatorRequestReceipt;
export interface CalendarOperationsRule extends Pick<CalendarIntegrationOperatorRule,
  'ruleId' | 'state' | 'selection' | 'configured' | 'pendingControl' | 'downstream'> {
  readonly capacity: null | {
    readonly activeSchedules: CalendarIntegrationRetainedBudget;
    readonly retainedSchedules: CalendarIntegrationRetainedBudget;
    readonly retainedOccurrences: CalendarIntegrationRetainedBudget;
  };
}
export interface CalendarOperationsInspection extends Omit<CalendarIntegrationInspection, 'rules'> {
  readonly rules: readonly CalendarOperationsRule[];
  readonly evidenceOwnerRequired: true;
  readonly snapshot: 'separate-source-and-jobs-observations';
}
export interface CalendarOperationsOptions extends CalendarReadOptions {
  readonly idempotencyKey: string;
  readonly expected: CalendarOperationsSelection;
}
export interface CalendarOperations {
  inspect(options?: CalendarReadOptions): Promise<CalendarOperationsInspection | null>;
  readonly requests: { get(key: string, options?: CalendarReadOptions): Promise<CalendarOperationsReceipt | null> };
  retire(ruleId: string, options: CalendarOperationsOptions): Promise<CalendarOperationsReceipt>;
  reactivate(ruleId: string, options: CalendarOperationsOptions): Promise<CalendarOperationsReceipt>;
}
