import path from 'node:path';

import type { CommandRunner } from '../../../../src/family/extension/commandRunner';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { runSteps, withStoppedNotice } from '../../../../src/family/extension/steppedRun';
import type { Report, SteppedRun } from '../../../../src/family/extension/steppedRun';
import { isSymbolicLink } from '../../../../src/family/extension/symbolicLink';
import { filterToolOutput } from '../../../../src/family/extension/toolOutput';
import type { DependencyReference, ProjectSummary } from '../shared/model';
import { buildInvocation } from './cargoCommands';
import type { Expectation, Plan, PlannedStep, SkippedChange } from './changePlan';
import {
  FileTransaction,
  readEditableText,
  writeRefusal,
} from '../../../../src/family/extension/fileWrites';
import { namesInBrief } from '../../../../src/family/text';
import { MAX_MANIFEST_CHARACTERS } from './manifest';
import { setString } from './tomlEdit';
import { compareVersions, parseVersion } from './versions';

export interface RunPorts {
  /** Whether the user asked to stop; checked before each step, never in the middle of one. */
  readonly cancelled?: () => boolean;
  readonly directoryOf: (project: ProjectSummary) => string;
  readonly executable: string;
  readonly log: (text: string) => void;
  /** Reads the projects from disk again, so the result is judged by what Cargo left there. */
  readonly readProjects: () => Promise<readonly ProjectSummary[]>;
  readonly run: CommandRunner;
  /**
   * What the manager's own editor needs to write a root `Cargo.toml` (a `[workspace.dependencies]`
   * step): the workspace folders, and whether the editor holds unsaved changes to a file. Without
   * it such a step is refused.
   */
  readonly edits?: {
    readonly hasUnsavedChanges: (fsPath: string) => boolean;
    readonly workspaceFolders: readonly string[];
  };
}

export interface StepOutcome {
  /** Where the manifest or the lock is not what the step aimed at. */
  readonly differences: readonly string[];
  readonly failure?: { readonly code: number; readonly summary: string };
  readonly step: PlannedStep;
}

const SUMMARY_LINES = 8;
const SUMMARY_CHARS = 800;

/**
 * Cargo's own account of why it refused, for a notification: from its first `error` line on, else
 * the last lines. Each address is reduced to its host and a token is hidden, it is shortened, and it
 * is never reworded.
 */
export function summarizeFailure(output: string): string {
  const lines = filterToolOutput(output)
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '');
  const first = lines.findIndex((line) => /^error\b/u.test(line));
  const picked = first >= 0 ? lines.slice(first, first + SUMMARY_LINES) : lines.slice(-6);
  const summary = picked.join('\n');

  return summary.length > SUMMARY_CHARS ? `${summary.slice(0, SUMMARY_CHARS - 1)}…` : summary;
}

/**
 * Runs the steps one at a time, so two commands never rewrite the same lock. A step Cargo refuses
 * does not stop the rest, and one it accepts is checked against what it left on disk.
 */
export function runPlan(plan: Plan, ports: RunPorts): Promise<SteppedRun<StepOutcome>> {
  return runSteps(plan.steps, ports.cancelled, (step) => runStep(step, ports));
}

async function runStep(step: PlannedStep, ports: RunPorts): Promise<StepOutcome> {
  let invocation;

  // `cargo generate-lockfile` over a lock that exists would move every version in it, so a lock that
  // appeared since the plan was made stops the step.
  if (step.change.type === 'lockfile' && (await lockAppeared(step, ports))) {
    return {
      differences: [],
      failure: {
        code: 1,
        summary: `${step.project.name} has a Cargo.lock now, so it was not regenerated.`,
      },
      step,
    };
  }

  try {
    invocation = buildInvocation(ports.executable, step.change);
  } catch (error) {
    return { differences: [], failure: { code: 1, summary: toErrorMessage(error) }, step };
  }

  if (step.change.type === 'workspace') {
    return runWorkspaceStep(step, step.change, invocation, ports);
  }

  ports.log(filterToolOutput(`${step.project.name}: cargo ${invocation.args.join(' ')}`));
  const result = await ports.run(invocation, ports.directoryOf(step.project));
  ports.log(filterToolOutput(result.output));

  if (result.code !== 0) {
    return {
      differences: await readBack(step, ports, changedDespiteError),
      failure: { code: result.code, summary: summarizeFailure(result.output) },
      step,
    };
  }

  return { differences: await readBack(step, ports, checkExpectations), step };
}

/**
 * Writes the new requirement into the root's `[workspace.dependencies]` with the manager's own
 * editor, then runs `cargo update --workspace` there. If anything fails, `Cargo.toml` and
 * `Cargo.lock` are both put back byte for byte, so a refused change leaves nothing behind.
 */
async function runWorkspaceStep(
  step: PlannedStep,
  change: Extract<PlannedStep['change'], { readonly type: 'workspace' }>,
  invocation: ReturnType<typeof buildInvocation>,
  ports: RunPorts,
): Promise<StepOutcome> {
  const fail = (summary: string): StepOutcome => ({
    differences: [],
    failure: { code: 1, summary },
    step,
  });

  if (!ports.edits) {
    return fail('[workspace.dependencies] cannot be edited here.');
  }

  const folder = ports.directoryOf(step.project);
  const manifest = path.join(folder, 'Cargo.toml');
  const refusal = await writeRefusal(
    manifest,
    ports.edits.workspaceFolders,
    ports.edits.hasUnsavedChanges,
  );

  if (refusal) {
    return fail(refusal);
  }

  // `cargo update --workspace` rewrites the lock, and a failure puts back the copy kept of it. A
  // committed link would have that copy read through it, so the step stops here, with nothing
  // changed, rather than at the writer's own refusal after the manifest is read.
  const lock = path.join(folder, 'Cargo.lock');

  if (await isSymbolicLink(lock)) {
    return fail(
      'Cargo.lock is a symbolic link, so neither it nor Cargo.toml is changed. Replace it with the file it points at.',
    );
  }

  const transaction = new FileTransaction();
  let result: Awaited<ReturnType<CommandRunner>>;

  try {
    const text = await readEditableText(manifest, MAX_MANIFEST_CHARACTERS);

    if (text === undefined) {
      return fail(`${step.project.name}'s Cargo.toml could not be read.`);
    }

    const entry = ['workspace', 'dependencies', change.key];
    const direct = setString(text, entry, change.requirement, MAX_MANIFEST_CHARACTERS);
    const edited = direct.ok
      ? direct
      : setString(text, [...entry, 'version'], change.requirement, MAX_MANIFEST_CHARACTERS);

    if (!edited.ok) {
      return fail(`${change.key} in [workspace.dependencies] was not changed: ${edited.reason}.`);
    }

    await transaction.keep(lock);
    await transaction.write(manifest, edited.text);
    ports.log(
      filterToolOutput(
        `${step.project.name}: [workspace.dependencies] ${change.key} = "${change.requirement}"`,
      ),
    );
    ports.log(filterToolOutput(`${step.project.name}: cargo ${invocation.args.join(' ')}`));
    result = await ports.run(invocation, folder);
    ports.log(filterToolOutput(result.output));
  } catch (error) {
    return fail(`${toErrorMessage(error)} ${await putBack(transaction)}`);
  }

  if (result.code !== 0) {
    return {
      differences: [],
      failure: {
        code: result.code,
        summary: `${summarizeFailure(result.output)}\n${await putBack(transaction)}`,
      },
      step,
    };
  }

  return { differences: await readBack(step, ports, checkExpectations), step };
}

async function putBack(transaction: FileTransaction): Promise<string> {
  try {
    await transaction.restore();
    return 'Cargo.toml and Cargo.lock were put back as they were.';
  } catch (error) {
    return toErrorMessage(error);
  }
}

async function lockAppeared(step: PlannedStep, ports: RunPorts): Promise<boolean> {
  try {
    const now = await ports.readProjects();

    return (step.created ?? []).some(
      (entry) => now.find((project) => project.uri === entry.projectUri)?.lock.kind !== 'none',
    );
  } catch {
    return true;
  }
}

async function readBack(
  step: PlannedStep,
  ports: RunPorts,
  check: (step: PlannedStep, after: readonly ProjectSummary[]) => string[],
): Promise<string[]> {
  try {
    return check(step, await ports.readProjects());
  } catch (error) {
    return [
      `${step.project.name} could not be read again after the change: ${toErrorMessage(error)}`,
    ];
  }
}

/** The declaration a step was about: its key in its section, not a target table or the workspace's. */
function declarationOf(
  project: ProjectSummary,
  expectation: Expectation,
): DependencyReference | undefined {
  return project.packages.find(
    (candidate) =>
      candidate.key === expectation.key &&
      candidate.kind === expectation.kind &&
      candidate.target === expectation.target,
  );
}

/** Where what Cargo left differs from what the step aimed at; nothing when they agree. */
export function checkExpectations(step: PlannedStep, after: readonly ProjectSummary[]): string[] {
  const missing = (step.created ?? []).flatMap((entry) => {
    const project = after.find((candidate) => candidate.uri === entry.projectUri);

    return project?.lock.kind === 'read'
      ? []
      : [`Cargo.lock was not created for ${entry.projectName}.`];
  });

  return [...missing, ...checkDeclarations(step, after)];
}

function checkDeclarations(step: PlannedStep, after: readonly ProjectSummary[]): string[] {
  return step.expectations.flatMap((expectation) => {
    const project = after.find((candidate) => candidate.uri === expectation.projectUri);

    return project
      ? difference(expectation, project)
      : [`${expectation.projectName} could not be read again after the change.`];
  });
}

function difference(expectation: Expectation, project: ProjectSummary): string[] {
  const { key, name } = expectation;
  const found = declarationOf(project, expectation);

  if (expectation.removed) {
    return found ? [`${key} is still declared in ${project.name}.`] : [];
  }

  if (!found) {
    return [`${key} is not declared in ${project.name} after the change.`];
  }

  if (expectation.requirement !== undefined && found.requirement !== expectation.requirement) {
    return [
      `Cargo wrote ${found.requirement ?? 'no requirement'} for ${name} in ${project.name}, not ${expectation.requirement}.`,
    ];
  }

  if (expectation.version === undefined) {
    return [];
  }

  if (found.baseline === undefined) {
    return [
      `Cargo.lock does not say which version of ${name} ${project.name} has after the change.`,
    ];
  }

  if (found.baseline === expectation.version) {
    return [];
  }

  const readable = parseVersion(found.baseline) && parseVersion(expectation.version);
  const prefix = `Cargo locked ${name} ${found.baseline} in ${project.name}`;

  if (readable && compareVersions(found.baseline, expectation.version) > 0) {
    return [
      `${prefix}, the highest ${found.requirement ?? 'the requirement'} allows, not ${expectation.version}.`,
    ];
  }

  return [
    `${prefix}, not ${expectation.version}.${found.baseline === expectation.before ? " It stayed where it was; Cargo's output says why." : ''}`,
  ];
}

/**
 * A command that failed after it had written `Cargo.toml` (seen: `cargo add` writes the manifest,
 * then resolves, and a resolution that fails leaves the new requirement behind). Compared with what
 * the manifest said before the step.
 */
function changedDespiteError(step: PlannedStep, after: readonly ProjectSummary[]): string[] {
  return step.expectations.flatMap((expectation) => {
    const project = after.find((candidate) => candidate.uri === expectation.projectUri);
    const found = project ? declarationOf(project, expectation) : undefined;

    if (!project || expectation.version === undefined || expectation.requirement === undefined) {
      return [];
    }

    return found && found.requirement !== expectation.requirementBefore
      ? [
          `Cargo.toml was changed before the error: ${expectation.key} is now ${found.requirement ?? 'without a requirement'} in ${project.name}, not ${expectation.requirementBefore ?? 'declared'}.`,
        ]
      : [];
  });
}

export interface RunReport extends Report {
  /** What Cargo printed is in the output channel, beyond what the message quotes. */
  readonly showOutput?: true;
}

/**
 * What to tell the user: Cargo's own words when it refused, and every way the result differs.
 * `notRun` is how many steps were left because the user cancelled; the step under way when they
 * did was finished, since Cargo is not stopped part-way.
 */
export function reportRun(
  title: string,
  outcomes: readonly StepOutcome[],
  skipped: readonly SkippedChange[],
  notRun = 0,
): RunReport {
  return withStoppedNotice(reportOutcomes(title, outcomes, skipped), notRun);
}

function reportOutcomes(
  title: string,
  outcomes: readonly StepOutcome[],
  skipped: readonly SkippedChange[],
): RunReport {
  const failed = outcomes.flatMap((outcome) =>
    outcome.failure ? [{ failure: outcome.failure, outcome }] : [],
  );
  const left = skipped.map(
    (entry) => `${entry.name}${entry.project ? ` in ${entry.project}` : ''}: ${entry.reason}`,
  );

  if (failed.length > 0) {
    const where = namesInBrief(
      failed.map(
        ({ failure, outcome }) =>
          `${outcome.step.project.name} (exit code ${String(failure.code)})`,
      ),
    );
    const said = failed[0]?.failure.summary;
    const changed = failed.flatMap(({ outcome }) => outcome.differences);

    return {
      level: 'error',
      message: `${title} failed in ${where}.${said ? ` ${said.replaceAll('\n', ' ')}` : ''}${changed.length > 0 ? ` ${changed.join(' ')}` : ''}`,
      showOutput: true,
    };
  }

  if (outcomes.length === 0) {
    return left.length > 0
      ? { level: 'warning', message: `Nothing was changed. ${left.join(' ')}` }
      : { level: 'information', message: 'Nothing to change.' };
  }

  const differences = outcomes.flatMap((outcome) => outcome.differences);
  const parts = [
    differences.length > 0
      ? `${title} finished, but the result is not what was chosen. ${differences.join(' ')}`
      : `${title} finished.`,
    ...(left.length > 0 ? [`Left alone: ${left.join(' ')}`] : []),
  ];

  return {
    level: differences.length > 0 || left.length > 0 ? 'warning' : 'information',
    message: parts.join(' '),
    ...(differences.some((text) => text.endsWith("Cargo's output says why."))
      ? { showOutput: true as const }
      : {}),
  };
}
