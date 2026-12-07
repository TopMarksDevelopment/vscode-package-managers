import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { CommandRunner } from '../../../../src/family/extension/commandRunner';
import { runSteps, withStoppedNotice } from '../../../../src/family/extension/steppedRun';
import { filterToolOutput } from '../../../../src/family/extension/toolOutput';
import type { Report, SteppedRun } from '../../../../src/family/extension/steppedRun';
import { namesInBrief } from '../../../../src/family/text';
import type { ProjectSummary } from '../shared/model';
import type { Expectation, Plan, PlannedStep, SkippedChange } from './changePlan';
import { allowDependencyMoves } from './changePlan';
import { heldByPartialUpdate, readableLines, stripAnsi, summarizeFailure } from './commandOutput';
import { buildInvocation, commandAddress } from './composerCommands';
import type { ComposerChange } from './composerCommands';
import { placeOf, switchesOffPackagist } from './repositories';
import type { RepositoryDirective } from './repositories';
import { sameVersion } from './updates';
import { compareVersions, parseVersion } from './versions';

export interface RunPorts {
  /** Whether the user asked to stop; checked before each step, never in the middle of one. */
  readonly cancelled?: () => boolean;
  readonly directoryOf: (project: ProjectSummary) => string;
  readonly executable: string;
  readonly log: (text: string) => void;
  /** Reads the projects from disk again, so the result is judged by what Composer left there. */
  readonly readProjects: () => Promise<readonly ProjectSummary[]>;
  /** What each project (by location) now declares under `repositories`, to judge a repository step. */
  readonly readRepositories: () => Promise<ReadonlyMap<string, readonly RepositoryDirective[]>>;
  readonly run: CommandRunner;
}

export interface StepOutcome {
  /** Where the lock or manifest is not what the step aimed at. */
  readonly differences: readonly string[];
  readonly failure?: {
    readonly code: number;
    /** Composer refused because a package is held at its locked version by a partial update. */
    readonly heldByPartialUpdate?: true;
    readonly summary: string;
  };
  /**
   * Composer removed the entry only when asked by its place, which up to 2.8 leaves the section as a
   * map with each entry under its position; see `removeByPlace`.
   */
  readonly removedByPlace?: true;
  readonly step: PlannedStep;
}

/**
 * Runs the steps one at a time. A step Composer refuses does not stop the rest, and one it accepts
 * is checked against what it left on disk.
 */
export function runPlan(plan: Plan, ports: RunPorts): Promise<SteppedRun<StepOutcome>> {
  return runSteps(plan.steps, ports.cancelled, (step) => runStep(step, ports));
}

async function runStep(step: PlannedStep, ports: RunPorts): Promise<StepOutcome> {
  const project = step.project;
  let invocation;

  try {
    invocation = buildInvocation(ports.executable, step.change);
  } catch (error) {
    return {
      differences: [],
      failure: { code: 1, summary: toErrorMessage(error) },
      step,
    };
  }

  // What a removal starts from, so that a second command is asked only of a first that did nothing.
  const before = step.change.type === 'removeRepository' ? await sectionOf(step, ports) : undefined;

  ports.log(filterToolOutput(commandText(project.name, step.change, invocation.args)));
  const result = await ports.run(invocation, ports.directoryOf(project));
  const output = withoutAddress(result.output, step.change);
  ports.log(filterToolOutput(stripAnsi(output)));

  if (result.code !== 0) {
    return {
      differences: [],
      failure: {
        code: result.code,
        summary: summarizeFailure(output),
        ...(heldByPartialUpdate(output) ? { heldByPartialUpdate: true as const } : {}),
      },
      step,
    };
  }

  const differences = await readBack(step, ports);

  return differences.length > 0 && step.change.type === 'removeRepository'
    ? ((await removeByPlace(step, ports, step.change.id, before)) ?? { differences, step })
    : { differences, step };
}

/** What a project declares under `repositories` now, as text to compare, or nothing if unreadable. */
async function sectionOf(step: PlannedStep, ports: RunPorts): Promise<string | undefined> {
  try {
    return JSON.stringify((await ports.readRepositories()).get(step.project.uri) ?? null);
  } catch {
    return undefined;
  }
}

/**
 * A removal by id that Composer accepted and did nothing for, asked again by the entry's place.
 * Composer up to 2.8 ignores `--unset repositories.<name>` for a named list entry, which it keeps
 * only under its index, and from 2.9 does the reverse for an index. Nothing here decides by version:
 * the first answer is read back, and an entry still there, with a place, is asked about again, once,
 * only when the first command left the section exactly as it was. One that changed something else
 * (it can delete a `{"<id>": false}` entry that shares the name) is not compounded by a second.
 * Nothing is returned where there is nothing else to ask, so the first result stands.
 */
async function removeByPlace(
  step: PlannedStep,
  ports: RunPorts,
  id: string,
  before: string | undefined,
): Promise<StepOutcome | undefined> {
  let position: string | undefined;

  try {
    const now = (await ports.readRepositories()).get(step.project.uri);

    if (before === undefined || JSON.stringify(now ?? null) !== before) {
      return undefined;
    }

    position = now?.flatMap((directive) =>
      directive.kind === 'add' && directive.repository.id === id && directive.repository.position
        ? [directive.repository.position]
        : [],
    )[0];
  } catch {
    return undefined;
  }

  if (position === undefined) {
    return undefined;
  }

  const change = { id, position, type: 'removeRepository' } as const;
  let invocation;

  try {
    invocation = buildInvocation(ports.executable, change);
  } catch {
    return undefined;
  }

  ports.log(filterToolOutput(commandText(step.project.name, change, invocation.args)));
  const result = await ports.run(invocation, ports.directoryOf(step.project));
  const output = withoutAddress(result.output, change);
  ports.log(filterToolOutput(stripAnsi(output)));

  return result.code !== 0
    ? { differences: [], failure: { code: result.code, summary: summarizeFailure(output) }, step }
    : { differences: await readBack(step, ports), removedByPlace: true, step };
}

async function readBack(step: PlannedStep, ports: RunPorts): Promise<string[]> {
  try {
    return step.source
      ? checkSourceExpectation(step, await ports.readRepositories())
      : step.packagist
        ? checkPackagistExpectation(step, await ports.readRepositories())
        : checkExpectations(step, await ports.readProjects());
  } catch (error) {
    return [
      `${step.project.name} could not be read again after the change: ${toErrorMessage(error)}`,
    ];
  }
}

/** Where what Composer left differs from what the step aimed at; nothing when they agree. */
export function checkExpectations(step: PlannedStep, after: readonly ProjectSummary[]): string[] {
  const project = after.find((candidate) => candidate.uri === step.project.uri);

  return project
    ? step.expectations.flatMap((expectation) => difference(expectation, project))
    : [`${step.project.name} could not be read again after the change.`];
}

/**
 * Where what a repository step left in `composer.json` differs from what it aimed at. The address
 * is compared and never repeated, because it may be where someone pasted a credential.
 */
export function checkSourceExpectation(
  step: PlannedStep,
  after: ReadonlyMap<string, readonly RepositoryDirective[]>,
): string[] {
  const { project, source } = step;
  const declared = after.get(project.uri);

  if (!source) {
    return [];
  }

  if (!declared) {
    return [`${project.name} could not be read again after the change.`];
  }

  const found = declared.flatMap((directive) =>
    directive.kind === 'add' && directive.repository.id === source.id ? [directive.repository] : [],
  );

  if (!source.declared) {
    return found.length > 0 ? [`${source.id} is still declared in ${project.name}.`] : [];
  }

  const [repository] = found;

  if (!repository) {
    return [`${source.id} is not declared in ${project.name} after the change.`];
  }

  const expected = source.repositoryType ?? 'composer';

  if (repository.type !== expected) {
    return [
      `${source.id} is declared in ${project.name} as a ${repository.type} repository, not a ${expected} one.`,
    ];
  }

  // A git address is not kept, so it is compared by where it is; the others by what was written.
  const same =
    expected === 'vcs'
      ? repository.place === placeOf('vcs', source.address).place
      : repository.url === source.address;

  return same
    ? []
    : [
        `Composer wrote a different address for ${source.id} in ${project.name} than the one chosen.`,
      ];
}

/** Where Packagist is not switched off or on in `composer.json` as the step asked. */
export function checkPackagistExpectation(
  step: PlannedStep,
  after: ReadonlyMap<string, readonly RepositoryDirective[]>,
): string[] {
  const declared = after.get(step.project.uri);

  if (!step.packagist) {
    return [];
  }

  if (!declared) {
    return [`${step.project.name} could not be read again after the change.`];
  }

  return declared.some(switchesOffPackagist) === step.packagist.off
    ? []
    : [
        step.packagist.off
          ? `Packagist is still switched on in ${step.project.name}.`
          : `Packagist is still switched off in ${step.project.name}.`,
      ];
}

/** Said of a result that differs when only what Composer printed can explain it. */
const POINTS_AT_OUTPUT = "Composer's output says why.";

function difference(expectation: Expectation, project: ProjectSummary): string[] {
  const { name } = expectation;
  const entry = project.packages.find((candidate) => candidate.name === name);

  if (expectation.removed) {
    return entry ? [`${name} is still declared in ${project.name}.`] : [];
  }

  if (!entry) {
    return [`${name} is no longer declared in ${project.name}.`];
  }

  // With no lock Composer was told to change the manifest only, and a step that aims at no release
  // aims at a constraint, so in both the constraint is all there is to check.
  if (expectation.version === undefined || !project.hasLock) {
    return expectation.constraint && entry.constraint !== expectation.constraint
      ? [
          `Composer wrote ${entry.constraint} for ${name} in ${project.name}, not ${expectation.constraint}.`,
        ]
      : [];
  }

  if (!entry.locked) {
    return [`composer.lock does not list ${name} for ${project.name} after the change.`];
  }

  if (sameVersion(entry.locked, expectation.version)) {
    return [];
  }

  const locked = parseVersion(entry.locked);
  const aimed = parseVersion(expectation.version);
  const prefix = `Composer locked ${name} ${entry.locked} in ${project.name}`;

  if (locked && aimed && compareVersions(locked, aimed) > 0) {
    return [`${prefix}, the highest ${entry.constraint} allows, not ${expectation.version}.`];
  }

  const stayed = expectation.before !== undefined && sameVersion(entry.locked, expectation.before);

  return [
    `${prefix}, not ${expectation.version}.${stayed ? ` It stayed where it was; ${POINTS_AT_OUTPUT}` : ''}`,
  ];
}

export interface RunReport extends Report {
  /** What Composer printed is in the output channel, beyond what the message quotes or refers to. */
  readonly showOutput?: true;
}

/**
 * What to tell the user: Composer's own words when it refused, and every way the result differs.
 * `notRun` is how many steps were left because the user cancelled; the step under way when they
 * did was finished, since Composer is not stopped part-way.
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
    outcome.failure ? [{ failure: outcome.failure, project: outcome.step.project.name }] : [],
  );
  const left = skipped.map(
    (entry) => `${entry.name}${entry.project ? ` in ${entry.project}` : ''}: ${entry.reason}`,
  );

  if (failed.length > 0) {
    const where = namesInBrief(
      failed.map(({ failure, project }) => `${project} (exit code ${String(failure.code)})`),
    );
    const said = failed[0]?.failure.summary;

    return {
      level: 'error',
      message: `${title} failed in ${where}.${said ? ` ${readableLines(said)}` : ''}`,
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
    ...(differences.length > 0
      ? [`${title} finished, but the result is not what was chosen. ${differences.join(' ')}`]
      : [`${title} finished.`]),
    ...(differences.length === 0
      ? [...insecureNotice(outcomes), ...rewriteNotice(outcomes), ...staleLockNotice(outcomes)]
      : []),
    ...(left.length > 0 ? [`Left alone: ${left.join(' ')}`] : []),
  ];

  return {
    level: differences.length > 0 || left.length > 0 ? 'warning' : 'information',
    message: parts.join(' '),
    ...(differences.some((text) => text.endsWith(POINTS_AT_OUTPUT))
      ? { showOutput: true as const }
      : {}),
  };
}

/** An added repository that Composer will refuse; the address itself is never repeated. */
function insecureNotice(outcomes: readonly StepOutcome[]): string[] {
  return outcomes.some(
    ({ step }) => step.change.type === 'addRepository' && step.change.address.startsWith('http:'),
  )
    ? [
        'Composer refuses an http address, even to this machine, unless config.secure-http is false in that project, so its commands will fail until the address is https.',
      ]
    : [];
}

/**
 * A removal Composer 2.8 or earlier did by place leaves `repositories` as a map keyed by position,
 * each entry keeping its `name`, which is how those versions file a list they change. Composer 2.9
 * and later refuses an entry in that form that has a name.
 */
function rewriteNotice(outcomes: readonly StepOutcome[]): string[] {
  const projects = [
    ...new Set(
      outcomes.flatMap(({ removedByPlace, step }) => (removedByPlace ? [step.project.name] : [])),
    ),
  ];

  return projects.length === 0
    ? []
    : [
        `Composer rewrote repositories in ${namesInBrief(projects)} with each entry under its position, as Composer 2.8 and earlier do. Composer 2.9 and later does not read an entry in that form that has a name, so edit composer.json before using a newer Composer.`,
      ];
}

/**
 * A repository change leaves a project's `composer.lock` out of date, which the view does not put
 * right; see the design's Sources section for why and what the command needs.
 */
function staleLockNotice(outcomes: readonly StepOutcome[]): string[] {
  const projects = [
    ...new Set(
      outcomes.flatMap(({ step }) =>
        (step.source || step.packagist) && step.project.hasLock ? [step.project.name] : [],
      ),
    ),
  ];

  return projects.length === 0
    ? []
    : [
        `composer.lock in ${namesInBrief(projects)} is now out of date, because Composer hashes the repositories into it, and Composer warns until you run composer update --lock there. That needs every repository to be reachable.`,
      ];
}

const ADDRESS_MASK = '<address>';

/**
 * One command as the log shows it: where it runs, then what. The address an Add passes is last, and
 * is left out, because it is the one argument that may hold what someone pasted by mistake.
 */
function commandText(project: string, change: ComposerChange, args: readonly string[]): string {
  const shown = change.type === 'addRepository' ? [...args.slice(0, -1), ADDRESS_MASK] : args;

  return `${project}: composer ${shown.join(' ')}`;
}

/** What Composer printed, without the address of the repository an Add was given. */
function withoutAddress(text: string, change: ComposerChange): string {
  if (change.type !== 'addRepository') {
    return text;
  }

  const address = commandAddress(change.address, change.repositoryType);

  return [change.address, ...(address.ok ? [address.href] : [])].reduce(
    (printed, form) => (form === '' ? printed : printed.replaceAll(form, ADDRESS_MASK)),
    text,
  );
}

export interface DependencyMoveOffer {
  /** Exactly what would run, so the user confirms a command and not a description of one. */
  readonly detail: string;
  readonly message: string;
  readonly plan: Plan;
}

/** What to ask after a refusal that a retry with dependencies could answer; nothing runs until confirmed. */
export function offerDependencyMoves(
  outcomes: readonly StepOutcome[],
): DependencyMoveOffer | undefined {
  const steps = outcomes.flatMap((outcome) => {
    const retry = outcome.failure?.heldByPartialUpdate
      ? allowDependencyMoves(outcome.step)
      : undefined;

    return retry ? [retry] : [];
  });

  if (steps.length === 0) {
    return undefined;
  }

  const commands = steps.flatMap((step) => [
    `${step.project.name}:`,
    `  composer ${buildInvocation('composer', step.change).args.join(' ')}`,
  ]);

  return {
    detail: [
      'Composer refused because a dependency is held at its locked version by a partial update. This runs the same change again:',
      '',
      ...commands,
      '',
      '--update-with-dependencies lets Composer also move the dependencies of the packages named, but not a package the project requires itself. It is not --with-all-dependencies, which this extension never uses.',
    ].join('\n'),
    message: 'Run it again with --update-with-dependencies?',
    plan: { skipped: [], steps },
  };
}
