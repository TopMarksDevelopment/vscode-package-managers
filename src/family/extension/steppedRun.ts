import { formatCount } from '../text';
import type { NotificationAction, UserInteraction } from './userInteraction';

export interface SteppedRun<R> {
  /** Steps left because the user cancelled; the one under way when they did was finished. */
  readonly notRun: number;
  readonly results: R[];
}

/**
 * Runs the steps one at a time, asking before each whether the user cancelled and never in the
 * middle of one: a step under way finishes, and the rest are counted, not run. A step that throws
 * ends the run, as it would without the check. Why a step is never killed:
 * docs/architecture/package-manager-family.md#cancelling-a-change.
 */
export async function runSteps<S, R>(
  steps: readonly S[],
  cancelled: (() => boolean) | undefined,
  runStep: (step: S) => Promise<R>,
): Promise<SteppedRun<R>> {
  const results: R[] = [];

  for (const step of steps) {
    if (cancelled?.()) {
      break;
    }

    results.push(await runStep(step));
  }

  return { notRun: steps.length - results.length, results };
}

/** A single step has nothing to cancel before, so it gets no Cancel button that would do nothing. */
export function offerCancel(steps: number): { readonly cancellable: boolean } {
  return { cancellable: steps > 1 };
}

/** What a manager shows when a change is done, in one of the three levels a notification has. */
export interface Report {
  readonly level: 'error' | 'information' | 'warning';
  readonly message: string;
}

/** The one sentence every manager says when a cancel left steps unrun. */
export function stoppedNotice(notRun: number): string {
  return `Stopped because you cancelled: ${formatCount(notRun, 'step')} not run, after the one under way finished.`;
}

/** The report with the notice added, and a clean one made a warning, since it is not what was asked. */
export function withStoppedNotice<T extends Report>(report: T, notRun: number): T {
  return notRun === 0
    ? report
    : {
        ...report,
        level: report.level === 'information' ? 'warning' : report.level,
        message: `${report.message} ${stoppedNotice(notRun)}`,
      };
}

export function showReport(ui: UserInteraction, report: Report, action?: NotificationAction): void {
  if (report.level === 'error') {
    ui.showError(report.message, action);
  } else if (report.level === 'warning') {
    ui.showWarning(report.message, action);
  } else {
    ui.showInformation(report.message);
  }
}
