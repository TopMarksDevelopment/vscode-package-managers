import { runSteps, withStoppedNotice } from '../../../../src/family/extension/steppedRun';
import { filterToolOutput } from '../../../../src/family/extension/toolOutput';
import type { Report, SteppedRun } from '../../../../src/family/extension/steppedRun';
import { namesInBrief } from '../../../../src/family/text';
import { buildInvocation } from './commands';
import type { CommandRunner } from './commands';
import type { PlannedChange } from './installPlan';

export interface RunPorts {
  /** Whether the user asked to stop; checked before each step, never in the middle of one. */
  readonly cancelled?: () => boolean;
  /** The project's folder on this disk, or undefined when it is not on this disk: nothing runs. */
  readonly directoryOf: (project: PlannedChange['project']) => string | undefined;
  readonly log: (text: string) => void;
  readonly run: CommandRunner;
}

export interface ChangeOutcome {
  /** Which project's package manager refused, and how; absent when it accepted the change. */
  readonly failure?: string;
}

/**
 * Runs each change through the project's own package manager, one at a time so two commands never
 * rewrite the same lockfile at once. A command that fails does not stop the rest.
 */
export function runChanges(
  plan: readonly PlannedChange[],
  ports: RunPorts,
): Promise<SteppedRun<ChangeOutcome>> {
  return runSteps(plan, ports.cancelled, async ({ change, project }) => {
    const directory = ports.directoryOf(project);

    if (directory === undefined) {
      return {
        failure: `${project.name} (its folder is not on this disk, so its package manager was not run)`,
      };
    }

    const invocation = buildInvocation(project.manager, change);

    ports.log(`${project.name}: ${invocation.command} ${invocation.args.join(' ')}`);
    const result = await ports.run(invocation, directory);
    ports.log(filterToolOutput(result.output));

    return result.code === 0
      ? {}
      : { failure: `${project.name} (${project.manager} exited with code ${String(result.code)})` };
  });
}

/** What to tell the user; `notRun` is how many changes a cancel left, after the one under way finished. */
export function reportChanges(
  title: string,
  outcomes: readonly ChangeOutcome[],
  notRun: number,
): Report {
  const failures = outcomes.flatMap((outcome) => (outcome.failure ? [outcome.failure] : []));

  return withStoppedNotice<Report>(
    failures.length > 0
      ? {
          level: 'error',
          message: `${title} failed in ${namesInBrief(failures)}. See the output channel for the command output.`,
        }
      : { level: 'information', message: `${title} finished.` },
    notRun,
  );
}
