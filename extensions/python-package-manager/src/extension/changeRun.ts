import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { runSteps, withStoppedNotice } from '../../../../src/family/extension/steppedRun';
import type { Report, SteppedRun } from '../../../../src/family/extension/steppedRun';
import { filterToolOutput } from '../../../../src/family/extension/toolOutput';
import { formatCount } from '../../../../src/family/text';
import type { DependencyReference, ProjectSummary, Tool } from '../shared/model';
import { sameSection } from '../shared/names';
import type { Expectation, Plan, PlannedStep, SkippedChange } from './changePlan';
import { CREDENTIAL_SETTINGS } from './ownSettings';
import { packageId } from './projects';
import { buildInvocation } from './toolCommands';
import { withheldCredentials } from './toolEffects';
import { TOOLS } from './toolExecutable';
import type { ToolRunner } from './toolRunner';
import type { KeyringChoice } from './userConfig';

export interface RunPorts {
  /** Whether the user asked to stop; checked before each step, never in the middle of one. */
  readonly cancelled?: () => boolean;
  readonly directoryOf: (project: PlannedStep['project']) => string;
  /** The executable of each tool that was found; a step for one that was not is refused. */
  readonly executables: Readonly<Partial<Record<Tool, string>>>;
  readonly log: (text: string) => void;
  /**
   * Reads the projects from disk again, with what blocks a change in each, so a step is judged by
   * what is there when it runs and its result by what the tool left.
   */
  readonly readProjects: () => Promise<readonly ProjectSummary[]>;
  /**
   * The user's own keyring choice, passed only when their `useKeyring` setting is on. Absent, both
   * tools are run with their keyrings off.
   */
  readonly keyring?: KeyringChoice;
  readonly run: ToolRunner;
}

export interface StepOutcome {
  /** Versions of other declarations that moved with the one asked for. */
  readonly alsoChanged: readonly string[];
  /** Where the file or the lock is not what the step aimed at. */
  readonly differences: readonly string[];
  readonly failure?: { readonly code: number; readonly summary: string };
  readonly step: PlannedStep;
}

const SUMMARY_LINES = 8;
const SUMMARY_CHARS = 800;
const LISTED_CHANGES = 6;

/** What either tool prints on the way that is not why it refused. */
const PROGRESS =
  /^(?:Using CPython|Using Python|Skipping virtualenv creation|Resolving dependencies|Updating dependencies|Resolved \d+ packages?|hint:)/u;

/**
 * The tool's own account of why it refused, for a notification: from its first `error` or `×` line
 * on, else what it printed that is not progress. Each address is reduced to its host and a token is
 * hidden, it is shortened, and it is never reworded.
 */
export function summarizeFailure(output: string): string {
  const lines = filterToolOutput(output)
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '' && !PROGRESS.test(line.trim()));
  const first = lines.findIndex((line) => /^\s*(?:error\b|×)/u.test(line));
  const picked = (first >= 0 ? lines.slice(first) : lines).slice(0, SUMMARY_LINES);
  const summary = picked.map((line) => line.trim()).join('\n');

  return summary.length > SUMMARY_CHARS ? `${summary.slice(0, SUMMARY_CHARS - 1)}…` : summary;
}

/**
 * Runs the steps one at a time, so two commands never rewrite the same lock. A step the tool
 * refuses does not stop the rest, and one it accepts is checked against what it left on disk.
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

async function runStep(step: PlannedStep, ports: RunPorts): Promise<StepOutcome> {
  let before: readonly ProjectSummary[];

  try {
    before = await ports.readProjects();
  } catch (error) {
    return refused(step, `${step.project.name} could not be read: ${toErrorMessage(error)}`);
  }

  // The plan was made from what the view showed; the step is judged by the disk as it is now.
  const blocked = blockedNow(step, before);

  if (blocked !== undefined) {
    return refused(step, blocked);
  }

  const executable = ports.executables[step.tool];

  if (executable === undefined) {
    return refused(step, `${TOOLS[step.tool].name} was not found, so nothing was run.`);
  }

  const keyring = keyringFor(step, before, ports);
  let invocation;

  try {
    invocation = buildInvocation(step.tool, executable, step.change, keyring);
  } catch (error) {
    return refused(step, toErrorMessage(error));
  }

  ports.log(
    filterToolOutput(
      `${step.project.name}: ${TOOLS[step.tool].command} ${invocation.args.join(' ')}`,
    ),
  );
  const withheld = withheldFor(step, before, ports);
  const result = await ports.run(
    invocation,
    ports.directoryOf(step.project),
    keyring,
    ...(withheld.length > 0 ? [withheld] : []),
  );
  ports.log(filterToolOutput(result.output));

  let after: readonly ProjectSummary[];

  try {
    after = await ports.readProjects();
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

  if (result.code !== 0) {
    return {
      alsoChanged: [],
      differences: changedDespiteError(step, after),
      failure: { code: result.code, summary: summarizeFailure(result.output) },
      step,
    };
  }

  return {
    alsoChanged: otherMoves(step, before, after),
    differences: checkExpectations(step, before, after),
    step,
  };
}

/** Every declaration of a package in one table of a project. */
function declarationsOf(
  project: ProjectSummary,
  expectation: Pick<Expectation, 'id' | 'section'>,
): DependencyReference[] {
  return project.packages.filter(
    (candidate) =>
      packageId(candidate.name) === expectation.id &&
      sameSection(candidate.section, expectation.section),
  );
}

/** Why the step is not run on the workspace as it is now, or undefined. */
/**
 * The keyring a step is run with: the user's own choice when their setting passes one, except that
 * Poetry's is off for a project whose own files (`pyproject.toml`, `poetry.toml`) name a source the
 * user has not listed the host of, or that fetches a git repository over http or https. Poetry asks
 * its keyring by a source's name and sends the answer to the address the file gives that name, and
 * for a git address it takes the name of any repository whose address has the same path, whatever
 * its host, so with it on such a file would choose where a stored password goes. Judged by the
 * project as it is on disk now, like everything else about a step.
 */
function keyringFor(
  step: PlannedStep,
  now: readonly ProjectSummary[],
  ports: RunPorts,
): KeyringChoice | undefined {
  const project = now.find((candidate) => candidate.uri === step.project.uri);
  const outside = project?.sourcesOutsideTrustedHosts ?? [];

  if (
    step.tool !== 'poetry' ||
    !ports.keyring?.poetry ||
    (outside.length === 0 && project?.gitOverHttp === undefined)
  ) {
    return ports.keyring;
  }

  ports.log(
    outside.length > 0
      ? `${step.project.name}: Poetry is run with its keyring off, because the project’s pyproject.toml or poetry.toml names a source (${outside.join(', ')}) whose host is not in ${CREDENTIAL_SETTINGS.trustedHosts}. Poetry would send the password its keyring holds for that name to the address the project gives it.`
      : `${step.project.name}: Poetry is run with its keyring off, because the project fetches a git repository over http or https, and Poetry would send the password its keyring holds for any repository whose address has the same path to that repository's host.`,
  );

  return { ...ports.keyring, poetry: false };
}

/**
 * The names whose credentials the step's tool is run without, read from the project as it is now:
 * each name its own files give an address on a host not in the user's `trustedIndexHosts`, and for
 * Poetry each repository at the path of one of its http(s) git addresses on another host. Poetry
 * would send that password, from its `auth.toml` or the environment as well as its keyring, to that
 * address, and uv the user name and password of `UV_INDEX_<NAME>_`; with Poetry's variable empty,
 * and uv's not there, neither sends one.
 */
function withheldFor(
  step: PlannedStep,
  now: readonly ProjectSummary[],
  ports: RunPorts,
): readonly string[] {
  const project = now.find((candidate) => candidate.uri === step.project.uri);
  const outside = project?.sourcesOutsideTrustedHosts ?? [];
  const git =
    step.tool === 'poetry'
      ? (project?.gitOverHttp?.withheld ?? []).filter((name) => !outside.includes(name))
      : [];

  if (outside.length > 0) {
    ports.log(`${step.project.name}: ${withheldCredentials(step.tool, outside)}`);
  }

  if (git.length > 0) {
    ports.log(
      `${step.project.name}: Poetry is run without the password of ${git.join(', ')}, or its client certificate, because the project fetches a git repository at the same path on another host, and Poetry would send that password there.`,
    );
  }

  return [...outside, ...git].sort();
}

function blockedNow(step: PlannedStep, now: readonly ProjectSummary[]): string | undefined {
  const project = now.find((candidate) => candidate.uri === step.project.uri);

  if (!project) {
    return `${step.project.name} is no longer in the workspace.`;
  }

  if (project.tool !== step.tool) {
    return `${project.name} no longer shows that its changes are made with ${TOOLS[step.tool].name}.`;
  }

  if (step.change.type === 'lockfile') {
    // A lock command over a lock that exists could move every version in it, so one that appeared
    // since the plan was made stops the step, in any project that shares it.
    const appeared = (step.created ?? []).some(
      (entry) => now.find((other) => other.uri === entry.projectUri)?.lock.kind !== 'none',
    );

    return appeared || !project.canCreateLock
      ? project.lock.kind === 'none' && !appeared
        ? (project.changeBlockedReason ?? `No lock can be created for ${project.name}.`)
        : `${project.name} has a lock now, so none was created.`
      : undefined;
  }

  if (project.changeBlockedReason !== undefined) {
    return project.changeBlockedReason;
  }

  for (const expectation of step.expectations) {
    const owner = now.find((candidate) => candidate.uri === expectation.projectUri);
    const declared = owner ? declarationsOf(owner, expectation) : [];
    const reason = owner
      ? (owner.changeBlockedReason ?? declarationBlock(step, expectation, declared))
      : `${expectation.projectName} is no longer in the workspace.`;

    if (reason !== undefined) {
      return reason;
    }
  }

  return undefined;
}

function declarationBlock(
  step: PlannedStep,
  expectation: Expectation,
  declared: readonly DependencyReference[],
): string | undefined {
  const [first] = declared;

  switch (step.change.type) {
    case 'add':
      if (declared.length > 1) {
        return `${expectation.id} is declared more than once in the same table of ${expectation.projectName} now.`;
      }

      // A new declaration is written where there is none; over one, only a pin is replaced.
      return first === undefined
        ? undefined
        : (first.requirementBlockedReason ??
            (first.pinned
              ? undefined
              : `${expectation.id} is no longer pinned in ${expectation.projectName}, and a range is never rewritten from here.`));
    case 'remove':
      return declared.find((entry) => entry.removeBlockedReason !== undefined)?.removeBlockedReason;
    case 'lock':
      return first === undefined
        ? `${expectation.id} is no longer declared in ${expectation.projectName}.`
        : first.requirement !== expectation.requirementBefore
          ? `The requirement of ${expectation.id} in ${expectation.projectName} changed since it was shown, so the lock was not moved.`
          : undefined;
    default:
      return undefined;
  }
}

/** Where what the tool left differs from what the step aimed at; nothing when they agree. */
export function checkExpectations(
  step: PlannedStep,
  before: readonly ProjectSummary[],
  after: readonly ProjectSummary[],
): string[] {
  const tool = TOOLS[step.tool].name;
  const missing = (step.created ?? []).flatMap((entry) => {
    const project = after.find((candidate) => candidate.uri === entry.projectUri);

    return project?.lock.kind === 'read' ? [] : [`No lock was created for ${entry.projectName}.`];
  });

  return [
    ...missing,
    ...step.expectations.flatMap((expectation) => {
      const project = after.find((candidate) => candidate.uri === expectation.projectUri);

      return project
        ? [
            ...difference(tool, expectation, project),
            ...elsewhere(tool, expectation, before, project),
          ]
        : [`${expectation.projectName} could not be read again after the change.`];
    }),
  ];
}

function difference(tool: string, expectation: Expectation, project: ProjectSummary): string[] {
  const { id } = expectation;
  const declared = declarationsOf(project, expectation);
  const [found] = declared;

  if (expectation.removed) {
    return found ? [`${id} is still declared in ${project.name}.`] : [];
  }

  if (!found) {
    return [`${id} is not declared in ${project.name} after the change.`];
  }

  if (declared.length > 1 && expectation.pin !== undefined) {
    return [
      `${tool} added a second declaration of ${id} in ${project.name} instead of changing the one there.`,
    ];
  }

  if (expectation.pin !== undefined && !found.pinned) {
    return [
      `${tool} wrote ${found.requirement ?? 'no requirement'} for ${id} in ${project.name}, not a pin of ${expectation.pin}.`,
    ];
  }

  if (expectation.pin === undefined && found.requirement !== expectation.requirementBefore) {
    return [
      `${tool} changed the requirement of ${id} in ${project.name} to ${found.requirement ?? 'none'}, which this step is not meant to do.`,
    ];
  }

  if (expectation.version === undefined || found.baseline === expectation.version) {
    return [];
  }

  if (found.baseline === undefined) {
    return [`The lock does not say which version of ${id} ${project.name} has after the change.`];
  }

  return [
    `${tool} locked ${id} ${found.baseline} in ${project.name}, not ${expectation.version}.${found.baseline === expectation.before ? ` It stayed where it was; ${tool}'s output says why.` : ''}`,
  ];
}

/**
 * A declaration of the same package in another table of the project that changed too: Poetry was
 * seen to remove a name from every group at once, and a tool may rewrite more than it was asked to.
 */
function elsewhere(
  tool: string,
  expectation: Expectation,
  before: readonly ProjectSummary[],
  project: ProjectSummary,
): string[] {
  const was = before.find((candidate) => candidate.uri === project.uri);
  const others = (source: ProjectSummary): string[] =>
    source.packages
      .filter(
        (candidate) =>
          packageId(candidate.name) === expectation.id &&
          !sameSection(candidate.section, expectation.section),
      )
      .map(
        (candidate) =>
          `${candidate.section.kind} ${candidate.section.name ?? ''} ${candidate.requirement ?? ''}`,
      )
      .sort();

  return was && others(was).join('\n') !== others(project).join('\n')
    ? [`${tool} also changed another declaration of ${expectation.id} in ${project.name}.`]
    : [];
}

/**
 * A command that failed after it had written the file. Both tools were seen to put the file back
 * when resolving fails; this is what says so if one ever does not.
 */
function changedDespiteError(step: PlannedStep, after: readonly ProjectSummary[]): string[] {
  return step.expectations.flatMap((expectation) => {
    const project = after.find((candidate) => candidate.uri === expectation.projectUri);

    if (!project || expectation.removed) {
      return [];
    }

    const [found] = declarationsOf(project, expectation);
    const now = found?.requirement;

    return now !== expectation.requirementBefore &&
      (found !== undefined || expectation.requirementBefore !== undefined)
      ? [
          `pyproject.toml was changed before the error: ${expectation.id} is now ${now ?? 'without a requirement'} in ${project.name}, not ${expectation.requirementBefore ?? 'undeclared'}.`,
        ]
      : [];
  });
}

/**
 * The locked versions of other declarations that moved, in any project: a lock is resolved as a
 * whole, and the members of a uv workspace share one, so a step can move what it was not asked to.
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
        expectation.projectUri === project.uri && expectation.id === packageId(reference.name),
    );

  for (const project of after) {
    const was = before.find((candidate) => candidate.uri === project.uri);

    if (!was || (step.change.type === 'lockfile' && was.lock.kind === 'none')) {
      continue;
    }

    for (const reference of project.packages) {
      const old = was.packages.find(
        (candidate) =>
          packageId(candidate.name) === packageId(reference.name) &&
          sameSection(candidate.section, reference.section),
      );

      if (
        old?.baseline !== undefined &&
        reference.baseline !== undefined &&
        old.baseline !== reference.baseline &&
        !asked(project, reference)
      ) {
        moves.add(`${reference.name} ${old.baseline} → ${reference.baseline} in ${project.name}`);
      }
    }
  }

  return [...moves];
}

export interface RunReport extends Report {
  /** What the tool printed is in the output channel, beyond what the message quotes. */
  readonly showOutput?: true;
}

/**
 * What to tell the user: the tool's own words when it refused, every way the result differs from
 * what was chosen, and what else moved. `notRun` is how many steps were left because the user
 * cancelled; the step under way when they did was finished, since a tool is not stopped part-way.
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
