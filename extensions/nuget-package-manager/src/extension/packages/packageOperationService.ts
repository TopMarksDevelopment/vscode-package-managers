import { toErrorMessage } from '../../../../../src/family/extension/sourcePlace';
import type { ProjectSummary } from '../../shared/model';
import { SerialQueue } from '../../../../../src/family/extension/concurrency';
import { runSteps } from '../../../../../src/family/extension/steppedRun';
import type { ProjectContext } from '../projects/packageResolution';
import type { ProjectFileSystem } from '../projects/projectContext';
import { MsbuildFileLoader } from '../projects/projectContext';
import type { OperationPlan, PackageOperation, PlannedFileChange } from './packageOperations';
import { planPackageOperations } from './packageOperations';

export interface OperationRequest {
  /** Called with the plan before anything is written; resolve false to cancel. */
  readonly confirm: (plan: OperationPlan) => Promise<boolean>;
  readonly knownProjects: readonly ProjectSummary[];
  readonly operations: readonly PackageOperation[];
  /**
   * Wraps the writing once the plan is confirmed, with how many steps it has, so the caller can show
   * progress and offer Cancel only where there is a step to cancel before. `cancelled` is asked
   * before each step and never inside one.
   */
  readonly whileWriting?: <T>(
    steps: number,
    write: (cancelled: () => boolean) => Promise<T>,
  ) => Promise<T>;
}

export type OperationOutcome =
  | {
      readonly notRun: number;
      readonly plan: OperationPlan;
      readonly status: 'applied';
      /** The files written, which are fewer than the plan's when a cancel left steps unrun. */
      readonly written: readonly PlannedFileChange[];
    }
  | { readonly plan: OperationPlan; readonly status: 'cancelled' }
  | { readonly plan: OperationPlan; readonly status: 'nothingToDo' };

/** A conflict with changes made outside the operation; nothing was written. */
export class OperationConflictError extends Error {}

export class PackageOperationService {
  private readonly queue = new SerialQueue();

  public constructor(private readonly fileSystem: ProjectFileSystem) {}

  /**
   * Plans and applies the operations against freshly read files. Operations run one at a time so
   * two changes to the same file can never interleave, and a failed write restores every file the
   * operation had already written.
   */
  public execute(request: OperationRequest): Promise<OperationOutcome> {
    return this.queue.run(async () => {
      const plan = planPackageOperations({
        contexts: await this.loadContexts(request.operations),
        knownProjects: request.knownProjects,
        operations: request.operations,
      });

      if (plan.changes.length === 0) {
        return { plan, status: 'nothingToDo' };
      }

      this.assertNoUnsavedChanges(plan);
      await this.assertWritable(plan);

      if (!(await request.confirm(plan))) {
        return { plan, status: 'cancelled' };
      }

      await this.assertUnchangedSincePlanning(plan);
      const whileWriting = request.whileWriting ?? ((_steps, write) => write(() => false));
      const { notRun, written } = await whileWriting(plan.steps.length, (cancelled) =>
        this.write(plan, cancelled),
      );

      return { notRun, plan, status: 'applied', written };
    });
  }

  private async loadContexts(
    operations: readonly PackageOperation[],
  ): Promise<Map<string, ProjectContext>> {
    const loader = new MsbuildFileLoader(this.fileSystem);
    const locations = [...new Set(operations.flatMap((operation) => operation.projectLocations))];
    const contexts = await Promise.all(
      locations.map(
        async (location) => [location, await loader.loadProjectContext(location)] as const,
      ),
    );
    return new Map(contexts);
  }

  private assertNoUnsavedChanges(plan: OperationPlan): void {
    const dirty = plan.changes.find((change) => this.fileSystem.hasUnsavedChanges(change.location));

    if (dirty) {
      throw new OperationConflictError(
        `${dirty.displayPath} has unsaved changes. Save or revert it before changing packages.`,
      );
    }
  }

  /**
   * Every file of the plan is checked before any is written, so a refused file (a link, or one whose
   * folder is outside the workspace once links are followed) leaves the others untouched too.
   */
  private async assertWritable(plan: OperationPlan): Promise<void> {
    for (const change of plan.changes) {
      const refusal = await this.fileSystem.writeRefusal(change.location);

      if (refusal) {
        throw new Error(refusal);
      }
    }
  }

  private async assertUnchangedSincePlanning(plan: OperationPlan): Promise<void> {
    this.assertNoUnsavedChanges(plan);
    await this.assertWritable(plan);

    for (const change of plan.changes) {
      if ((await this.fileSystem.readText(change.location)) !== change.before) {
        throw new OperationConflictError(
          `${change.displayPath} changed while the package change was pending. Review it and try again.`,
        );
      }
    }
  }

  /**
   * Writes a step at a time. A failed write puts back every file already written, in earlier steps
   * too, and the one being written; a cancel only stops before the next step, since each step on
   * its own leaves valid files.
   */
  private async write(
    plan: OperationPlan,
    cancelled: () => boolean,
  ): Promise<{ readonly notRun: number; readonly written: readonly PlannedFileChange[] }> {
    const writes = this.fileSystem.startWrites();
    const written: PlannedFileChange[] = [];

    try {
      const { notRun } = await runSteps(plan.steps, cancelled, async (step) => {
        for (const change of step) {
          await writes.write(change.location, change.after);
          written.push(change);
        }
      });

      return { notRun, written };
    } catch (error) {
      let recovery = written.length > 0 ? ' Files already changed were restored.' : '';

      try {
        await writes.restore();
      } catch (restoreError) {
        recovery = ` These files need manual review: ${toErrorMessage(restoreError)}`;
      }

      throw new Error(`Writing package changes failed: ${toErrorMessage(error)}.${recovery}`, {
        cause: error,
      });
    }
  }
}
