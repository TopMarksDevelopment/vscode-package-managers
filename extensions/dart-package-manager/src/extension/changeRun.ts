import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { runSteps, withStoppedNotice } from '../../../../src/family/extension/steppedRun';
import type { Report, SteppedRun } from '../../../../src/family/extension/steppedRun';
import { filterToolOutput } from '../../../../src/family/extension/toolOutput';
import { formatCount } from '../../../../src/family/text';
import type { DependencyReference, ProjectSummary } from '../shared/model';
import type { Expectation, Plan, PlannedStep, SkippedChange } from './changePlan';
import type { HostedSource } from './projects';
import { declarationKey } from './projects';
import { buildInvocation } from './pubCommands';
import type { PubRunner } from './pubRunner';
import { allows, parseConstraint, parseVersion } from './versions';

/** The workspace as it is on disk now, with what blocks a change in each project. */
export interface WorkspaceRead {
  readonly hostedSources: ReadonlyMap<string, HostedSource>;
  readonly projects: readonly ProjectSummary[];
}

export interface RunPorts {
  /** Whether the user asked to stop; checked before each step, never in the middle of one. */
  readonly cancelled?: () => boolean;
  readonly directoryOf: (project: PlannedStep['project']) => string;
  /** The Dart of each kind that was found; a step for one that was not is refused. */
  readonly executables: {
    readonly dart?: string;
    readonly flutter?: { readonly executable: string; readonly root: string };
  };
  readonly log: (text: string) => void;
  /** A pubspec's text as it is now, to tell which a step rewrote; undefined when it is gone. */
  readonly readPubspec: (uri: string) => Promise<string | undefined>;
  /**
   * Reads the workspace from disk again, so a step is judged by what is there when it runs and its
   * result by what pub left.
   */
  readonly readWorkspace: () => Promise<WorkspaceRead>;
  readonly run: PubRunner;
}

export interface StepOutcome {
  /** Locked versions of other declarations that moved with the one asked for. */
  readonly alsoChanged: readonly string[];
  /** Where the files are not what the step aimed at. */
  readonly differences: readonly string[];
  readonly failure?: { readonly code: number; readonly summary: string };
  readonly step: PlannedStep;
}

const SUMMARY_LINES = 8;
const SUMMARY_CHARS = 800;
const LISTED_CHANGES = 6;

/** What pub prints on the way that is not why it refused. */
const PROGRESS =
  /^(?:Resolving dependencies|Downloading packages|Got dependencies|No dependencies changed|Changed \d+ dependenc|\d+ packages? (?:has|have) newer|Try `dart pub outdated`|"[^"]+" is already in|"[^"]+" was found in|[+>< ] [a-z_][a-z0-9_]* )/u;

/**
 * Pub's own account of why it refused, for a notification: what it printed that is not progress,
 * with each address reduced to its host and anything like a token hidden, shortened and never
 * reworded.
 */
export function summarizeFailure(output: string): string {
  const lines = filterToolOutput(output)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !PROGRESS.test(line));
  const summary = lines.slice(0, SUMMARY_LINES).join('\n');

  return summary.length > SUMMARY_CHARS ? `${summary.slice(0, SUMMARY_CHARS - 1)}…` : summary;
}

/**
 * Runs the steps one at a time, so two commands never rewrite the same lock. A step pub refuses
 * does not stop the rest, and one it accepts is checked against what it left on disk.
 */
export function runPlan(plan: Plan, ports: RunPorts): Promise<SteppedRun<StepOutcome>> {
  return runSteps(plan.steps, ports.cancelled, (step) => runStep(step, ports));
}

const refused = (step: PlannedStep, summary: string): StepOutcome => ({
  alsoChanged: [],
  differences: [],
  failure: { code: 1, summary },
  step,
});

async function snapshot(
  projects: readonly ProjectSummary[],
  ports: RunPorts,
): Promise<Map<string, string | undefined>> {
  const texts = new Map<string, string | undefined>();

  for (const project of projects) {
    texts.set(project.uri, await ports.readPubspec(project.uri));
  }

  return texts;
}

async function runStep(step: PlannedStep, ports: RunPorts): Promise<StepOutcome> {
  let before: WorkspaceRead;
  let textsBefore: Map<string, string | undefined>;

  try {
    before = await ports.readWorkspace();
    textsBefore = await snapshot(before.projects, ports);
  } catch (error) {
    return refused(step, `${step.project.name} could not be read: ${toErrorMessage(error)}`);
  }

  // The plan was made from what the view showed; the step is judged by the disk as it is now.
  const blocked = blockedNow(step, before);

  if (blocked !== undefined) {
    return refused(step, blocked);
  }

  const dart = step.flutter ? ports.executables.flutter?.executable : ports.executables.dart;

  if (dart === undefined) {
    return refused(
      step,
      `${step.flutter ? 'Flutter’s Dart' : 'Dart'} was not found, so nothing was run.`,
    );
  }

  let invocation;

  try {
    invocation = buildInvocation(dart, step.change);
  } catch (error) {
    return refused(step, toErrorMessage(error));
  }

  ports.log(filterToolOutput(`${step.project.name}: dart ${invocation.args.join(' ')}`));
  const result = await ports.run(
    invocation,
    ports.directoryOf(step.project),
    step.flutter ? ports.executables.flutter?.root : undefined,
  );
  ports.log(filterToolOutput(result.output));

  let after: WorkspaceRead;
  let textsAfter: Map<string, string | undefined>;

  try {
    after = await ports.readWorkspace();
    textsAfter = await snapshot(after.projects, ports);
  } catch (error) {
    return {
      alsoChanged: [],
      differences: [
        `${step.project.name} could not be read again after the change: ${toErrorMessage(error)}`,
      ],
      step,
      ...(result.code === 0
        ? {}
        : { failure: { code: result.code, summary: summarizeFailure(result.output) } }),
    };
  }

  const rewritten = otherPubspecs(step, textsBefore, textsAfter, after.projects);

  if (result.code !== 0) {
    return {
      alsoChanged: [],
      differences: [...changedDespiteError(step, textsBefore, textsAfter, after), ...rewritten],
      failure: { code: result.code, summary: summarizeFailure(result.output) },
      step,
    };
  }

  return {
    alsoChanged: otherMoves(step, before.projects, after.projects),
    differences: [...checkExpectations(step, after, textsBefore, textsAfter), ...rewritten],
    step,
  };
}

/** The declarations of a package in a project, in every section. */
function declarationsOf(project: ProjectSummary, name: string): DependencyReference[] {
  return project.packages.filter((candidate) => candidate.name === name);
}

function sameSource(left: HostedSource | undefined, right: HostedSource | undefined): boolean {
  return (
    left?.kind === right?.kind &&
    (left?.kind !== 'url' || right?.kind !== 'url' || left.url === right.url)
  );
}

/** Why the step is not run on the workspace as it is now, or undefined. */
function blockedNow(step: PlannedStep, now: WorkspaceRead): string | undefined {
  const project = now.projects.find((candidate) => candidate.uri === step.project.uri);

  if (!project) {
    return `${step.project.name} is no longer in the workspace.`;
  }

  if (project.changeBlockedReason !== undefined) {
    return project.changeBlockedReason;
  }

  if (project.flutter !== step.flutter) {
    return `Whether ${project.name} uses Flutter changed since it was shown, so nothing was run.`;
  }

  for (const expectation of step.expectations) {
    const owner = now.projects.find((candidate) => candidate.uri === expectation.projectUri);

    if (!owner) {
      return `${expectation.projectName} is no longer in the workspace.`;
    }

    const reason = owner.changeBlockedReason ?? declarationNow(step, expectation, owner, now);

    if (reason !== undefined) {
      return reason;
    }
  }

  return undefined;
}

/**
 * Whether the declaration is still the one the plan was made from: the same section, constraint,
 * source and repository, no override, and for a lock move the same locked version and a lock that
 * matches. A change between the view and the step (a file swapped, an override planted) stops it.
 */
function declarationNow(
  step: PlannedStep,
  expectation: Expectation,
  project: ProjectSummary,
  now: WorkspaceRead,
): string | undefined {
  const declared = declarationsOf(project, expectation.name);
  const [found] = declared;
  const changed = `${expectation.name} in ${project.name} changed since it was shown, so nothing was run.`;

  if (declared.some((entry) => entry.overridden)) {
    return `${expectation.name} is overridden in ${project.name} now: the override, not the constraint, decides its version, so nothing was run.`;
  }

  const isNew = step.change.type === 'add' && expectation.constraintBefore === undefined;

  if (isNew) {
    return found === undefined
      ? undefined
      : `${expectation.name} is declared in ${project.name} now, so it was not added again.`;
  }

  if (
    declared.length !== 1 ||
    found === undefined ||
    found.section !== expectation.section ||
    found.source !== 'hosted' ||
    found.constraint !== expectation.constraintBefore
  ) {
    return changed;
  }

  if (step.change.type === 'remove') {
    return undefined;
  }

  const source = now.hostedSources.get(declarationKey(project.uri, found.section, found.name));

  if (expectation.source !== undefined && !sameSource(source, expectation.source)) {
    return `The repository ${expectation.name} comes from in ${project.name} changed since it was shown, so nothing was run.`;
  }

  if (step.change.type === 'upgrade') {
    if (project.lockStale !== undefined) {
      return project.lockStale;
    }

    if (found.locked !== expectation.lockedBefore) {
      return changed;
    }
  }

  return undefined;
}

function constraintAllows(constraint: string | undefined, version: string): boolean | undefined {
  const parsed = parseVersion(version);

  try {
    return parsed ? allows(parseConstraint(constraint ?? 'any'), parsed) : undefined;
  } catch {
    return undefined;
  }
}

/** Where what pub left differs from what the step aimed at; nothing when they agree. */
export function checkExpectations(
  step: PlannedStep,
  after: WorkspaceRead,
  textsBefore: ReadonlyMap<string, string | undefined>,
  textsAfter: ReadonlyMap<string, string | undefined>,
): string[] {
  return step.expectations.flatMap((expectation) => {
    const project = after.projects.find((candidate) => candidate.uri === expectation.projectUri);

    if (!project) {
      return [`${expectation.projectName} could not be read again after the change.`];
    }

    const { name } = expectation;
    const declared = declarationsOf(project, name);
    const [found] = declared;

    if (expectation.removed) {
      return found ? [`${name} is still declared in ${project.name}.`] : [];
    }

    if (!found) {
      return [`${name} is not declared in ${project.name} after the change.`];
    }

    const differences: string[] = [];

    if (declared.length > 1 || found.section !== expectation.section) {
      differences.push(
        `pub declared ${name} in ${declared.map((entry) => entry.section).join(' and ')} of ${project.name}, not in ${expectation.section} alone.`,
      );
    }

    if (step.change.type === 'upgrade') {
      if (textsBefore.get(project.uri) !== textsAfter.get(project.uri)) {
        differences.push(
          `pub upgrade changed ${project.relativePath}, which moving the lock is not meant to do.`,
        );
      }
    } else if (found.constraint !== expectation.constraint) {
      differences.push(
        `pub wrote ${found.constraint ?? 'no constraint'} for ${name} in ${project.name}, not ${expectation.constraint ?? ''}.`,
      );
    }

    const source = after.hostedSources.get(declarationKey(project.uri, found.section, name));

    if (
      found.source !== 'hosted' ||
      (expectation.source !== undefined && !sameSource(source, expectation.source))
    ) {
      differences.push(`pub changed where ${name} comes from in ${project.name}.`);
    }

    if (found.locked === undefined) {
      differences.push(`The lock does not say which version of ${name} ${project.name} has now.`);
    } else if (expectation.locked !== undefined && found.locked !== expectation.locked) {
      differences.push(
        `pub locked ${name} ${found.locked} in ${project.name}, not ${expectation.locked}.${found.locked === expectation.lockedBefore ? ' It stayed where it was; pub’s output says why.' : ''}`,
      );
    } else if (constraintAllows(found.constraint, found.locked) === false) {
      differences.push(
        `The lock has ${name} ${found.locked} in ${project.name}, which ${found.constraint ?? ''} does not allow.`,
      );
    }

    return differences;
  });
}

/** A pubspec other than the step's own that pub rewrote; no command is meant to. */
function otherPubspecs(
  step: PlannedStep,
  before: ReadonlyMap<string, string | undefined>,
  after: ReadonlyMap<string, string | undefined>,
  projects: readonly ProjectSummary[],
): string[] {
  return projects
    .filter(
      (project) =>
        project.uri !== step.project.uri &&
        before.has(project.uri) &&
        before.get(project.uri) !== after.get(project.uri),
    )
    .map(
      (project) =>
        `${project.relativePath} changed during the step, which only ${step.project.relativePath} was meant to.`,
    );
}

/**
 * A command that failed after it had written the pubspec. Pub writes it only after resolving
 * succeeds (seen with Dart 3.14.1: a failed add left both files byte for byte); this is what says
 * so if it ever does not.
 */
function changedDespiteError(
  step: PlannedStep,
  before: ReadonlyMap<string, string | undefined>,
  after: ReadonlyMap<string, string | undefined>,
  now: WorkspaceRead,
): string[] {
  const project = now.projects.find((candidate) => candidate.uri === step.project.uri);

  return project && before.get(project.uri) !== after.get(project.uri)
    ? [`${project.relativePath} was changed before the error.`]
    : [];
}

/**
 * The locked versions of other declarations that moved, in any project: a lock is resolved as a
 * whole, and the members of a workspace share one, so a step can move what it was not asked to.
 */
function otherMoves(
  step: PlannedStep,
  before: readonly ProjectSummary[],
  after: readonly ProjectSummary[],
): string[] {
  const moves = new Set<string>();
  const asked = (project: ProjectSummary, reference: DependencyReference): boolean =>
    step.expectations.some(
      (expectation) =>
        expectation.projectUri === project.uri && expectation.name === reference.name,
    );

  for (const project of after) {
    const was = before.find((candidate) => candidate.uri === project.uri);

    if (!was) {
      continue;
    }

    for (const reference of project.packages) {
      const old = was.packages.find(
        (candidate) => candidate.name === reference.name && candidate.section === reference.section,
      );

      if (
        old?.locked !== undefined &&
        reference.locked !== undefined &&
        old.locked !== reference.locked &&
        !asked(project, reference)
      ) {
        moves.add(`${reference.name} ${old.locked} → ${reference.locked} in ${project.name}`);
      }
    }
  }

  return [...moves];
}

export interface RunReport extends Report {
  /** What pub printed is in the output channel, beyond what the message quotes. */
  readonly showOutput?: true;
}

/**
 * What to tell the user: pub's own words when it refused, every way the result differs from what
 * was chosen, and what else moved. `notRun` is how many steps were left because the user
 * cancelled; the step under way when they did was finished, since pub is not stopped part-way.
 */
export function reportRun(
  title: string,
  outcomes: readonly StepOutcome[],
  skipped: readonly SkippedChange[],
  notRun = 0,
): RunReport {
  return withStoppedNotice(reportOutcomes(title, outcomes, skipped), notRun);
}

function listed(changes: readonly string[]): string {
  const shown = changes.slice(0, LISTED_CHANGES).join('; ');

  return changes.length > LISTED_CHANGES
    ? `${shown}; and ${formatCount(changes.length - LISTED_CHANGES, 'more')}`
    : shown;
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
    const where = failed
      .map(
        ({ failure, outcome }) =>
          `${outcome.step.project.name} (exit code ${String(failure.code)})`,
      )
      .join(', ');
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
  const also = [...new Set(outcomes.flatMap((outcome) => outcome.alsoChanged))];
  const parts = [
    differences.length > 0
      ? `${title} finished, but the result is not what was chosen. ${differences.join(' ')}`
      : `${title} finished.`,
    ...(also.length > 0 ? [`The lock also moved ${listed(also)}.`] : []),
    ...(left.length > 0 ? [`Left alone: ${left.join(' ')}`] : []),
  ];

  return {
    level: differences.length > 0 || left.length > 0 ? 'warning' : 'information',
    message: parts.join(' '),
    ...(differences.some((text) => text.endsWith('output says why.'))
      ? { showOutput: true as const }
      : {}),
  };
}
