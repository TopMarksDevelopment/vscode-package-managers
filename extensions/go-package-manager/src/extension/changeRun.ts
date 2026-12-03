import type { CommandRunner } from '../../../../src/family/extension/commandRunner';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { runSteps, withStoppedNotice } from '../../../../src/family/extension/steppedRun';
import type { Report, SteppedRun } from '../../../../src/family/extension/steppedRun';
import { filterToolOutput } from '../../../../src/family/extension/toolOutput';
import { formatCount } from '../../../../src/family/text';
import { installBlockReason, removeBlockReason } from './changeGuards';
import type { PlannedStep, SkippedChange } from './changePlan';
import type { Plan } from './changePlan';
import { buildInvocation } from './goCommands';
import type { GoMod } from './goMod';
import type { Discovery } from './projects';
import { compareVersions } from './versions';

export interface RunPorts {
  /** Whether the user asked to stop; checked before each step, never in the middle of one. */
  readonly cancelled?: () => boolean;
  readonly directoryOf: (project: PlannedStep['project']) => string;
  readonly executable: string;
  readonly log: (text: string) => void;
  /** Reads the workspace from disk again, so a result is judged by what Go left there. */
  readonly read: () => Promise<Discovery>;
  readonly run: CommandRunner;
}

export interface StepOutcome {
  /** Requirements, `go` line and `toolchain` line Go changed besides the one asked for. */
  readonly alsoChanged: readonly string[];
  /** The `go` or `toolchain` line moved, which is a larger change than a version. */
  readonly changedGoLines: boolean;
  /** Where go.mod or go.sum is not what the step aimed at. */
  readonly differences: readonly string[];
  readonly failure?: { readonly code: number; readonly summary: string };
  /** Worth knowing, and not wrong: for example that Go recorded a module as `// indirect`. */
  readonly notes: readonly string[];
  readonly step: PlannedStep;
}

const SUMMARY_LINES = 8;
const SUMMARY_CHARS = 800;
const LISTED_CHANGES = 6;

/**
 * Go's own account of why it refused, for a notification: from its first line that is not just
 * progress (`go: downloading …`) on, else the last lines. Each address is reduced to its host and a
 * token is hidden, it is shortened, and it is never reworded.
 */
export function summarizeFailure(output: string): string {
  const lines = filterToolOutput(output)
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '');
  const first = lines.findIndex((line) => !/^go: (?:downloading|finding|extracting) /u.test(line));
  const picked = first >= 0 ? lines.slice(first, first + SUMMARY_LINES) : lines.slice(-6);
  const summary = picked.join('\n');

  return summary.length > SUMMARY_CHARS ? `${summary.slice(0, SUMMARY_CHARS - 1)}…` : summary;
}

/**
 * Runs the steps one at a time, so two commands never rewrite the same file. A step Go refuses does
 * not stop the rest, and one it accepts is checked against what it left on disk.
 */
export function runPlan(plan: Plan, ports: RunPorts): Promise<SteppedRun<StepOutcome>> {
  return runSteps(plan.steps, ports.cancelled, (step) => runStep(step, ports));
}

const nothing = (step: PlannedStep, extra: Partial<StepOutcome>): StepOutcome => ({
  alsoChanged: [],
  changedGoLines: false,
  differences: [],
  notes: [],
  step,
  ...extra,
});

const failed = (
  step: PlannedStep,
  summary: string,
  extra: Partial<StepOutcome> = {},
): StepOutcome => nothing(step, { failure: { code: 1, summary }, ...extra });

async function runStep(step: PlannedStep, ports: RunPorts): Promise<StepOutcome> {
  let before: Discovery;

  try {
    before = await ports.read();
  } catch (error) {
    return failed(step, `${step.project.name} could not be read: ${toErrorMessage(error)}`);
  }

  // The plan was made from what the view showed; the step is judged by the disk as it is now.
  const project = before.projects.find((candidate) => candidate.uri === step.project.uri);
  const mod = before.mods.get(step.project.uri);

  if (!project || !mod) {
    return failed(step, `${step.project.name} is no longer in the workspace.`);
  }

  const { change } = step;
  const reference =
    'path' in change ? project.packages.find((item) => item.path === change.path) : undefined;
  const blocked =
    change.type === 'get'
      ? installBlockReason(project, reference)
      : change.type === 'drop'
        ? removeBlockReason(project, reference)
        : project.lock.kind !== 'none'
          ? `${project.name} has a go.sum now, so it was not created.`
          : undefined;

  if (blocked !== undefined) {
    return failed(step, blocked);
  }

  const current = change.type === 'get' ? highest(mod, change.path) : undefined;

  if (
    change.type === 'get' &&
    step.direction === 'raise' &&
    current !== undefined &&
    compareVersions(current, change.version) >= 0
  ) {
    return nothing(step, { notes: [`${project.name} already requires ${current}.`] });
  }

  let invocation;
  let directory: string;

  try {
    invocation = buildInvocation(ports.executable, change);
    directory = ports.directoryOf(step.project);
  } catch (error) {
    return failed(step, toErrorMessage(error));
  }

  ports.log(filterToolOutput(`${project.name}: go ${invocation.args.join(' ')}`));
  const result = await ports.run(invocation, directory);
  ports.log(filterToolOutput(result.output));

  let after: Discovery;

  try {
    after = await ports.read();
  } catch (error) {
    return nothing(step, {
      differences: [
        `${project.name} could not be read again after the change: ${toErrorMessage(error)}`,
      ],
      ...(result.code === 0
        ? {}
        : { failure: { code: result.code, summary: summarizeFailure(result.output) } }),
    });
  }

  const now = after.mods.get(step.project.uri);
  const moved = now
    ? describeMoves(mod, now, change.type === 'sum' ? undefined : (change as { path: string }).path)
    : emptyMoves;

  if (result.code !== 0) {
    return nothing(step, {
      differences:
        moved.all.length > 0
          ? [`go.mod was changed before the error: ${moved.all.join('; ')}.`]
          : [],
      failure: { code: result.code, summary: summarizeFailure(result.output) },
    });
  }

  return nothing(step, {
    alsoChanged: moved.others,
    changedGoLines: moved.goLines,
    ...judge(step, project.name, mod, now, after),
  });
}

/** The highest version a go.mod requires a module at, direct or indirect. */
function highest(mod: GoMod, path: string): string | undefined {
  return mod.requires
    .filter((item) => item.path === path)
    .map((item) => item.version)
    .sort((left, right) => compareVersions(right, left))[0];
}

interface Moves {
  /** Every difference, the asked-for module's included. */
  readonly all: string[];
  readonly goLines: boolean;
  /** Everything except the module the step was about. */
  readonly others: string[];
}

const emptyMoves: Moves = { all: [], goLines: false, others: [] };

/**
 * What differs between two readings of a go.mod: each requirement (direct or indirect) added,
 * removed or moved, and the `go` and `toolchain` lines. `asked` is the module the step was about,
 * whose own move is the point of the step and so is not "also".
 */
function describeMoves(before: GoMod, after: GoMod, asked: string | undefined): Moves {
  const all: string[] = [];
  const others: string[] = [];
  const paths = new Set([...before.requires, ...after.requires].map((item) => item.path));

  for (const path of [...paths].sort()) {
    const was = highest(before, path);
    const is = highest(after, path);

    if (was === is) {
      continue;
    }

    const text =
      was === undefined
        ? `${path} added at ${is ?? ''}`
        : is === undefined
          ? `${path} ${was} removed`
          : `${path} ${was} → ${is}`;

    all.push(text);

    if (path !== asked) {
      others.push(text);
    }
  }

  let goLines = false;

  for (const [name, was, is] of [
    ['the go line', before.goVersion, after.goVersion],
    ['the toolchain line', before.toolchain, after.toolchain],
  ] as const) {
    if (was !== is) {
      const text = `${name} ${was ?? 'none'} → ${is ?? 'none'}`;

      all.push(text);
      others.push(text);
      goLines = true;
    }
  }

  return { all, goLines, others };
}

/** Where what Go left differs from what the step aimed at, and what is worth saying besides. */
function judge(
  step: PlannedStep,
  name: string,
  before: GoMod,
  now: GoMod | undefined,
  after: Discovery,
): { readonly differences: string[]; readonly notes: string[] } {
  const { change } = step;

  if (!now) {
    return { differences: [`${name} could not be read again after the change.`], notes: [] };
  }

  if (change.type === 'sum') {
    const project = after.projects.find((candidate) => candidate.uri === step.project.uri);

    return {
      differences: [
        ...(project?.lock.kind === 'read' ? [] : [`go.sum was not created for ${name}.`]),
        ...(describeMoves(before, now, undefined).all.length > 0
          ? [`go.mod changed in ${name}, which this command is not meant to do.`]
          : []),
      ],
      notes: [],
    };
  }

  const found = highest(now, change.path);

  if (change.type === 'drop') {
    return {
      differences:
        found === undefined ? [] : [`${change.path} is still required in ${name} (${found}).`],
      notes: [],
    };
  }

  if (found === undefined) {
    return {
      differences: [`${change.path} is not required in ${name} after the change.`],
      notes: [],
    };
  }

  const entry = now.requires.find((item) => item.path === change.path && item.version === found);
  const wasThere = before.requires.some((item) => item.path === change.path);

  return {
    differences:
      found === change.version
        ? []
        : [`Go recorded ${found} for ${change.path} in ${name}, not ${change.version}.`],
    notes:
      entry?.indirect && !wasThere
        ? [
            `${change.path} is recorded in ${name} as // indirect, because no package in the project imports it yet. This view lists direct requirements only, so it will show once code imports it and go mod tidy has run.`,
          ]
        : [],
  };
}

export interface RunReport extends Report {
  /** What Go printed is in the output channel, beyond what the message quotes. */
  readonly showOutput?: true;
}

/**
 * What to tell the user: Go's own words when it refused, every way the result differs from what was
 * chosen, and everything else Go changed. `notRun` is how many steps were left because the user
 * cancelled; the step under way when they did was finished, since Go is not stopped part-way.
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
  const problems = outcomes.flatMap((outcome) =>
    outcome.failure ? [{ failure: outcome.failure, outcome }] : [],
  );
  const left = skipped.map(
    (entry) => `${entry.name}${entry.project ? ` in ${entry.project}` : ''}: ${entry.reason}`,
  );

  if (problems.length > 0) {
    const where = problems
      .map(
        ({ failure, outcome }) =>
          `${outcome.step.project.name} (exit code ${String(failure.code)})`,
      )
      .join(', ');
    const said = problems[0]?.failure.summary;
    const changed = problems.flatMap(({ outcome }) => outcome.differences);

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
  const also = outcomes.flatMap((outcome) =>
    outcome.alsoChanged.length > 0
      ? [`${outcome.step.project.name}: ${listed(outcome.alsoChanged)}`]
      : [],
  );
  const notes = outcomes.flatMap((outcome) => outcome.notes);
  const parts = [
    differences.length > 0
      ? `${title} finished, but the result is not what was chosen. ${differences.join(' ')}`
      : `${title} finished.`,
    ...(also.length > 0 ? [`Go also changed in ${also.join('. In ')}.`] : []),
    ...(notes.length > 0 ? [notes.join(' ')] : []),
    ...(left.length > 0 ? [`Left alone: ${left.join(' ')}`] : []),
  ];
  const goLines = outcomes.some((outcome) => outcome.changedGoLines);

  return {
    level: differences.length > 0 || left.length > 0 || goLines ? 'warning' : 'information',
    message: parts.join(' '),
  };
}
