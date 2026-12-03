import { withStoppedNotice } from '../../../../../src/family/extension/steppedRun';
import type { Report } from '../../../../../src/family/extension/steppedRun';
import { formatCount } from '../../../../../src/family/text';
import type { PlannedFileChange, OperationPlan } from './packageOperations';

/** What to tell the user once files were written; `notRun` is how many steps a cancel left. */
export function reportApplied(
  title: string,
  plan: OperationPlan,
  written: readonly PlannedFileChange[],
  notRun: number,
): Report {
  const skipped =
    plan.skipped.length > 0
      ? ` ${formatCount(plan.skipped.length, 'project')} skipped; see the output channel.`
      : '';

  return withStoppedNotice<Report>(
    {
      level: 'information',
      message: `${title} completed: ${formatCount(written.length, 'file')} updated.${skipped}`,
    },
    notRun,
  );
}
