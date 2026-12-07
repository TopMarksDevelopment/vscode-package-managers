import { SerialQueue } from '../../../../src/family/extension/concurrency';
import {
  FileTransaction,
  readEditableText,
  writeRefusal,
} from '../../../../src/family/extension/fileWrites';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { Report } from '../../../../src/family/extension/steppedRun';
import { runSteps, withStoppedNotice } from '../../../../src/family/extension/steppedRun';
import { namesInBrief } from '../../../../src/family/text';
import type { PackageInstall } from '../shared/model';
import type { Expectation, Plan, PlannedStep } from './changePlan';
import { applyPomEdits } from './pomEdit';
import { MAX_POM_CHARACTERS } from './pomXml';
import type { Discovery } from './projects';

/**
 * Runs a plan: each POM is read fresh just before it is written and must still be the text the plan
 * was made from, is edited by the manager's own editor, written through the family writer (a link,
 * a folder outside the workspace and unsaved editor changes refused; a temporary file and a rename)
 * and read back. A failure in any file puts back every file the change wrote. After the last file,
 * the workspace is read again and every version compared with what the change meant.
 */

export interface RunPorts {
  /** Whether the user asked to stop; checked between files, never during one. */
  readonly cancelled?: () => boolean;
  readonly fsPathOf: (location: string) => string;
  readonly hasUnsavedChanges: (fsPath: string) => boolean;
  readonly log: (text: string) => void;
  /** A fresh read of every POM, for the comparison after the change. */
  readonly read: () => Promise<Discovery>;
  readonly workspaceFolders: readonly string[];
}

export interface RunOutcome {
  /** Where the POMs, read again, differ from what the change meant. */
  readonly differences: readonly string[];
  /** Why the change stopped, and that what it wrote was put back. */
  readonly failure?: string;
  /** Files left because the user cancelled. */
  readonly notRun: number;
  readonly written: readonly string[];
}

class StepFailure extends Error {}

/**
 * Changes run one at a time, so two never interleave their reads and writes: the second reads what
 * the first left, finds it is not what it was planned from, and refuses.
 */
const queue = new SerialQueue();

export function runPlan(plan: Plan, ports: RunPorts): Promise<RunOutcome> {
  return queue.run(() => run(plan, ports));
}

async function run(plan: Plan, ports: RunPorts): Promise<RunOutcome> {
  const transaction = new FileTransaction();
  const written: string[] = [];
  let notRun = 0;

  try {
    const stepped = await runSteps(plan.steps, ports.cancelled, async (step) => {
      await writeStep(step, transaction, ports);
      written.push(step.displayPath);
    });
    notRun = stepped.notRun;
  } catch (error) {
    const reason = error instanceof StepFailure ? error.message : toErrorMessage(error);

    return {
      differences: [],
      failure: `${reason} ${await putBack(transaction, written)}`.trim(),
      notRun: 0,
      written: [],
    };
  }

  if (written.length === 0) {
    return { differences: [], notRun, written };
  }

  let differences: string[];

  try {
    const after = await ports.read();
    // A cancelled change wrote only some files, so only theirs are compared.
    const done = new Set(plan.steps.slice(0, written.length).flatMap(projectsOf));
    differences = plan.expectations
      .filter((expectation) => notRun === 0 || done.has(expectation.projectUri))
      .flatMap((expectation) => compare(expectation, after));
  } catch (error) {
    differences = [`The POMs could not be read again after the change: ${toErrorMessage(error)}`];
  }

  return { differences, notRun, written };
}

function projectsOf(step: PlannedStep): string[] {
  return step.edits.flatMap((edit) => edit.affects.map((project) => project.projectUri));
}

async function writeStep(
  step: PlannedStep,
  transaction: FileTransaction,
  ports: RunPorts,
): Promise<void> {
  const fsPath = ports.fsPathOf(step.location);
  const fail = (reason: string): never => {
    throw new StepFailure(`${step.displayPath}: ${reason}`);
  };
  const refusal = await writeRefusal(fsPath, ports.workspaceFolders, ports.hasUnsavedChanges);

  if (refusal) {
    fail(refusal);
  }

  const current = await readEditableText(fsPath, MAX_POM_CHARACTERS).catch((error: unknown) =>
    fail(toErrorMessage(error)),
  );

  // The plan's text came from the reader, which drops a byte-order mark; the writer keeps it.
  if (current === undefined || withoutMark(current) !== withoutMark(step.before)) {
    throw new StepFailure(
      `${step.displayPath} changed after this change was planned, so it was not written. Try again.`,
    );
  }

  const edited = applyPomEdits(
    current,
    step.edits.map((planned) => planned.edit),
  );

  if (!edited.ok) {
    return fail(edited.reason);
  }

  await transaction.write(fsPath, edited.text);
  const after = await readEditableText(fsPath, MAX_POM_CHARACTERS).catch(() => undefined);

  if (after !== edited.text) {
    fail('It was changed by something else while it was being written.');
  }

  ports.log(
    `${step.displayPath}: ${step.edits.map((planned) => describeEdit(planned.edit)).join('; ')}`,
  );
}

function withoutMark(text: string | undefined): string | undefined {
  return text?.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function describeEdit(edit: PlannedStep['edits'][number]['edit']): string {
  switch (edit.kind) {
    case 'setProperty':
      return `${edit.name} = ${edit.value}`;
    case 'setVersion':
      return `${edit.dependency.groupId}:${edit.dependency.artifactId} version ${edit.value}`;
    case 'addDependency':
      return `added ${edit.groupId}:${edit.artifactId}${edit.version ? ` ${edit.version}` : ''}`;
    case 'removeDependency':
      return `removed ${edit.dependency.groupId}:${edit.dependency.artifactId}`;
  }
}

async function putBack(transaction: FileTransaction, written: readonly string[]): Promise<string> {
  try {
    await transaction.restore();
    return written.length > 0
      ? `Every file the change had written (${namesInBrief(written)}) was put back as it was.`
      : 'Nothing was written.';
  } catch (error) {
    return toErrorMessage(error);
  }
}

function sameInstall(expectation: Expectation, install: PackageInstall): boolean {
  return (
    install.projectUri === expectation.projectUri &&
    install.profile === expectation.profile &&
    install.type === expectation.type &&
    install.classifier === expectation.classifier
  );
}

/** Where a project, read again, differs from what the change meant for it; nothing when it agrees. */
function compare(expectation: Expectation, after: Discovery): string[] {
  const name = expectation.id.split(':')[1] ?? expectation.id;
  const where = expectation.projectName;
  const found = (
    after.packages.find((entry) => entry.id === expectation.id)?.installs ?? []
  ).filter((install) => sameInstall(expectation, install));

  if (expectation.kind === 'removed') {
    return found.some((install) => !install.inheritedFrom)
      ? [`${name} is still declared in ${where} after the change.`]
      : [];
  }

  if (found.length === 0) {
    return [`${name} is not declared in ${where} after the change.`];
  }

  return found
    .filter((install) => install.version !== expectation.version)
    .map(
      (install) =>
        `${name} is ${install.version ?? 'without a version'} in ${where} after the change, not ${expectation.version}.${install.origin.summary ? ` It is set by: ${install.origin.summary}.` : ''}`,
    );
}

/** What to tell the user, in the levels a notification has. */
export function reportRun(title: string, plan: Plan, outcome: RunOutcome): Report {
  const left = plan.skipped.map(
    (entry) => `${entry.name}${entry.project ? ` in ${entry.project}` : ''}: ${entry.reason}`,
  );

  if (outcome.failure) {
    return { level: 'error', message: `${title} failed. ${outcome.failure}` };
  }

  if (plan.steps.length === 0) {
    return left.length > 0
      ? { level: 'warning', message: `Nothing was changed. ${left.join(' ')}` }
      : { level: 'information', message: 'Nothing to change.' };
  }

  const parts = [
    outcome.differences.length > 0
      ? `${title} finished, but the POMs do not say what was chosen. ${outcome.differences.join(' ')}`
      : `${title} finished.`,
    ...(left.length > 0 ? [`Left alone: ${left.join(' ')}`] : []),
  ];

  return withStoppedNotice(
    {
      level: outcome.differences.length > 0 || left.length > 0 ? 'warning' : 'information',
      message: parts.join(' '),
    },
    outcome.notRun,
  );
}
