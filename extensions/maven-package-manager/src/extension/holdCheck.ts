import type { InstalledPackage, PackageInstall } from '../shared/model';
import type { Plan, PlanInput, PlannedEdit, PlannedStep } from './changePlan';
import type { WorkspaceFiles } from './files';
import type { PomEdit } from './pomEdit';
import { applyPomEdits } from './pomEdit';
import { RemotePoms } from './pomResolver';
import type { Discovery } from './projects';
import { discoverProjects } from './projects';
import type { RepositoryPoms } from './repositoryPoms';
import type { MavenSettings } from './userSettings';

/**
 * Whether edits would move a held declaration, found by asking the resolver itself: the workspace
 * is read again with the edits made in memory, by the same model builder that reads versions for
 * the view, and every held declaration's version is compared with what it was. One check, whatever
 * the reason an edit reaches it: a property, a compound version, a parent's management, a BOM
 * imported at a property, a BOM nested in another, a BOM that is a workspace module, a property set
 * from another property.
 *
 * It fails closed. A held declaration whose version cannot be worked out keeps every workspace POM
 * its model was read from as it is (its own, its parents, each workspace BOM it imports and theirs
 * in turn), since what an edit there does to it cannot be seen; and a held declaration whose
 * version is lost, or whose model comes to be read from other POMs, counts as moved.
 *
 * The first read is of the workspace as it is, through the same path every later read takes, so
 * each held version is compared with one read the same way.
 */

export interface HoldCheckPorts {
  /** Reads the workspace as discovery does, through the files given. */
  readonly discover: (files: WorkspaceFiles) => Promise<Discovery>;
  readonly files: WorkspaceFiles;
  readonly isHeld: (projectUri: string, id: string) => boolean;
}

/**
 * What one check needs: the workspace read again as discovery reads it, with edits made, each POM
 * parsed once and remote POMs read once for the whole check. A change's check may fetch a remote
 * POM it needs (the BOM version an Update would import, say), since what the change does to a hold
 * cannot be known otherwise. The marks' check (`keptOnly`) asks no repository: a POM not read
 * before reads as unknown, so what it would reach counts as reaching a hold.
 */
export function holdCheckPorts(options: {
  readonly central: RepositoryPoms;
  readonly files: WorkspaceFiles;
  readonly isHeld: HoldCheckPorts['isHeld'];
  readonly keptOnly: boolean;
  readonly settings: Pick<MavenSettings, 'blocked'>;
}): HoldCheckPorts {
  const { central, files, isHeld, keptOnly, settings } = options;
  const reuse = {
    parsed: new Map(),
    remote: new RemotePoms(central, settings.blocked, keptOnly),
  };

  return {
    discover: (overlaid) => discoverProjects(overlaid, { central, reuse, settings }),
    files,
    isHeld,
  };
}

/** How a check is run: stopped from outside, and told of each read of the workspace. */
export interface HoldCheckRun {
  readonly onRead?: () => void;
  readonly signal?: AbortSignal;
}

/** Background checks of which only the latest counts: starting one stops the one before. */
export class LatestCheck {
  private current: AbortController | undefined;

  public begin(): AbortSignal {
    this.current?.abort();
    this.current = new AbortController();
    return this.current.signal;
  }
}

/** Thrown when a check's signal is aborted, at its next read. */
export class HoldCheckStopped extends Error {
  public constructor() {
    super('The check for holds was stopped.');
    this.name = 'HoldCheckStopped';
  }
}

interface HeldVersion {
  /** The workspace POMs its project's model was read from, sorted, for telling a change. */
  readonly consulted: string;
  readonly id: string;
  readonly key: string;
  readonly projectName: string;
  readonly projectUri: string;
  readonly version: string | undefined;
}

/** What a set of edits would do to a hold, when anything: the hold, and how it is reached. */
type Reach =
  | { readonly hold: HeldVersion; readonly kind: 'moved' }
  | { readonly hold: HeldVersion; readonly kind: 'unknown' };

interface CheckedEdit {
  readonly before: string;
  readonly description: string;
  readonly edit: PomEdit;
  readonly key: string | undefined;
  readonly location: string;
}

/** The text a check writes where it only needs a version to change: one no POM would have. */
export const PROBE_VERSION = '0.0.0-hold-check';

/** At most this many places are checked when marking what holds share. */
export const MAX_MARK_PROBES = 200;

/** One declaration across two reads: its project, artifact and flavour, and which of those it is. */
function declarations(
  packages: readonly InstalledPackage[],
): { readonly entry: InstalledPackage; readonly install: PackageInstall; readonly key: string }[] {
  const seen = new Map<string, number>();

  return packages.flatMap((entry) =>
    entry.installs.map((install) => {
      const base = [
        install.projectUri,
        entry.id,
        install.profile ?? '',
        install.type ?? 'jar',
        install.classifier ?? '',
      ].join('|');
      const index = seen.get(base) ?? 0;
      seen.set(base, index + 1);
      return { entry, install, key: `${base}|${String(index)}` };
    }),
  );
}

function consultedBy(discovery: Discovery, projectUri: string): readonly string[] {
  return discovery.changes.consulted.get(projectUri) ?? [projectUri];
}

function consultedKey(discovery: Discovery, projectUri: string): string {
  return [...consultedBy(discovery, projectUri)].sort().join('\u0000');
}

function heldVersions(discovery: Discovery, isHeld: HoldCheckPorts['isHeld']): HeldVersion[] {
  return declarations(discovery.packages)
    .filter(({ entry, install }) => isHeld(install.projectUri, entry.id))
    .map(({ entry, install, key }) => ({
      consulted: consultedKey(discovery, install.projectUri),
      id: entry.id,
      key,
      projectName: install.projectName,
      projectUri: install.projectUri,
      version: install.version,
    }));
}

/**
 * The workspace's files with some POMs' text replaced. Every answer from the files themselves (the
 * search, whether a place may be read, each text) is kept for the whole check.
 */
function overlay(
  files: WorkspaceFiles,
  cache: Map<string, Promise<unknown>>,
  texts: ReadonlyMap<string, string>,
): WorkspaceFiles {
  const kept = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    let answer = cache.get(key) as Promise<T> | undefined;

    if (!answer) {
      answer = read();
      cache.set(key, answer);
    }

    return answer;
  };

  return {
    displayPath: (location) => files.displayPath(location),
    findPoms: (max) => kept(`find\u0000${String(max)}`, () => files.findPoms(max)),
    isReadable: (location) => kept(`readable\u0000${location}`, () => files.isReadable(location)),
    join: (location, relative) => files.join(location, relative),
    readText: (location, maxCharacters) => {
      const replaced = texts.get(location);

      return replaced === undefined
        ? kept(`text\u0000${location}\u0000${String(maxCharacters)}`, () =>
            files.readText(location, maxCharacters),
          )
        : Promise.resolve(replaced);
    },
  };
}

/** Lets other work in the extension host run between reads of the workspace. */
function yieldToHost(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

class Checker {
  private readonly cache = new Map<string, Promise<unknown>>();
  /** Workspace POMs a held declaration of unknown version was read from, each with that hold. */
  private readonly unknown = new Map<string, HeldVersion>();

  private constructor(
    private readonly held: readonly HeldVersion[],
    private readonly ports: HoldCheckPorts,
    private readonly run: HoldCheckRun,
    baseline: Discovery,
  ) {
    for (const hold of held) {
      if (hold.version === undefined) {
        for (const location of consultedBy(baseline, hold.projectUri)) {
          if (!this.unknown.has(location)) {
            this.unknown.set(location, hold);
          }
        }
      }
    }
  }

  /** A checker for the workspace as it is now, read once through the check's own path. */
  public static async start(ports: HoldCheckPorts, run: HoldCheckRun): Promise<Checker> {
    const cache = new Map<string, Promise<unknown>>();
    const baseline = await Checker.read(ports, run, overlay(ports.files, cache, new Map()));
    const checker = new Checker(heldVersions(baseline, ports.isHeld), ports, run, baseline);

    for (const [key, value] of cache) {
      checker.cache.set(key, value);
    }

    return checker;
  }

  private static async read(
    ports: HoldCheckPorts,
    run: HoldCheckRun,
    files: WorkspaceFiles,
  ): Promise<Discovery> {
    if (run.signal?.aborted) {
      throw new HoldCheckStopped();
    }

    await yieldToHost();

    if (run.signal?.aborted) {
      throw new HoldCheckStopped();
    }

    const discovery = await ports.discover(files);
    run.onRead?.();
    return discovery;
  }

  public get holds(): boolean {
    return this.held.length > 0;
  }

  /** Whether a POM is one a held declaration of unknown version is read from. */
  public unknownAt(location: string): HeldVersion | undefined {
    return this.unknown.get(location);
  }

  /** What these edits, made together, would do to a hold; undefined when nothing. */
  public async reach(edits: readonly CheckedEdit[]): Promise<Reach | undefined> {
    for (const { location } of edits) {
      const hold = this.unknown.get(location);

      if (hold) {
        return { hold, kind: 'unknown' };
      }
    }

    if (edits.length === 0) {
      return undefined;
    }

    const texts = new Map<string, string>();

    for (const location of new Set(edits.map((edit) => edit.location))) {
      const here = edits.filter((edit) => edit.location === location);
      const applied = applyPomEdits(
        here[0]?.before ?? '',
        here.map((edit) => edit.edit),
      );

      // An edit the editor refuses is refused again, with its reason, when the plan runs.
      if (!applied.ok) {
        return undefined;
      }

      texts.set(location, applied.text);
    }

    const after = await Checker.read(
      this.ports,
      this.run,
      overlay(this.ports.files, this.cache, texts),
    );
    const versions = new Map(
      declarations(after.packages).map(({ install, key }) => [key, install.version]),
    );
    const moved = this.held.find(
      (hold) =>
        !versions.has(hold.key) ||
        versions.get(hold.key) !== hold.version ||
        consultedKey(after, hold.projectUri) !== hold.consulted,
    );

    return moved ? { hold: moved, kind: 'moved' } : undefined;
  }

  /**
   * Edits of `edits` that together reach a hold, found by halving: each one found is the first
   * whose addition, to those found so far, reaches it. `edits` together must reach one.
   */
  public async culprits(edits: readonly CheckedEdit[]): Promise<CheckedEdit[]> {
    const found: CheckedEdit[] = [];
    let remaining = [...edits];

    while (remaining.length > 0 && !(await this.reach(found))) {
      // The shortest start of `remaining` that, with what is found, reaches a hold.
      let low = 1;
      let high = remaining.length;

      while (low < high) {
        const middle = Math.floor((low + high) / 2);

        if (await this.reach([...found, ...remaining.slice(0, middle)])) {
          high = middle;
        } else {
          low = middle + 1;
        }
      }

      const culprit = remaining[low - 1];

      if (!culprit) {
        break;
      }

      found.push(culprit);
      remaining = remaining.slice(0, low - 1);
    }

    return found;
  }
}

function checkedEdits(steps: readonly PlannedStep[]): CheckedEdit[] {
  return steps.flatMap((step) =>
    step.edits.map((edit: PlannedEdit) => ({
      before: step.before,
      description: edit.description,
      edit: edit.edit,
      key: edit.key,
      location: step.location,
    })),
  );
}

/** Why the edits named are kept as they are, in words. */
export function heldBackReason(reach: Reach, descriptions: readonly string[]): string {
  const { hold } = reach;
  const [first = 'this edit', ...others] = descriptions;
  const edit =
    others.length === 0
      ? capitalise(first)
      : `${capitalise(first)}, made together with ${joinWords(others)},`;
  const neither =
    others.length === 0 ? 'it is not' : others.length === 1 ? 'neither is' : 'none is';

  return reach.kind === 'unknown'
    ? `${hold.id} is held in ${hold.projectName}, and its version could not be worked out. ${edit} is in a POM it is read from, so ${neither} made.`
    : `${edit} would also change ${hold.id}, which is held in ${hold.projectName}, so ${neither} made.`;
}

/**
 * Update and Consolidate with holds. The plan's edits are checked together first, which is one
 * read of the workspace when they reach no hold. When they do, halving finds the edits that reach
 * one, alone or together; only those are kept as they are, the plan is made again without them,
 * and the new plan is checked the same way.
 */
export async function planWithHolds(
  plan: (input: PlanInput) => Plan,
  input: PlanInput,
  ports: HoldCheckPorts,
  run: HoldCheckRun = {},
): Promise<Plan> {
  const held = { ...input, isHeld: ports.isHeld };

  if (!holdsAny(input.packages, ports.isHeld)) {
    return plan(held);
  }

  const checker = await Checker.start(ports, run);
  const blocked = new Map<string, string>();

  if (!checker.holds) {
    return plan(held);
  }

  for (;;) {
    const planned = plan(blocked.size > 0 ? { ...held, blocked } : held);
    const edits = checkedEdits(planned.steps);
    const reach = await checker.reach(edits);

    if (!reach) {
      return planned;
    }

    const culprits = await checker.culprits(edits);
    const reason = (await checker.reach(culprits)) ?? reach;
    const keyed = culprits.filter((edit) => edit.key !== undefined && !blocked.has(edit.key));

    if (keyed.length === 0) {
      // Planned again although kept as it is: a plan that sets a held declaration by choice (an
      // Install of a version), which a hold does not stop.
      if (culprits.every((edit) => edit.key !== undefined)) {
        return planned;
      }

      // Every edit Update and Consolidate plan sets a place, so each found can be kept as it is;
      // one that could not would make the loop endless, so the change is refused instead.
      throw new Error(heldBackReason(reason, [...new Set(culprits.map((e) => e.description))]));
    }

    for (const edit of keyed) {
      const others = culprits.filter((other) => other !== edit).map((other) => other.description);
      blocked.set(edit.key ?? '', heldBackReason(reason, [edit.description, ...new Set(others)]));
    }
  }
}

/**
 * The places whose change would move a held declaration, for marking what is held through sharing:
 * each place a declaration's version is set, given a version no POM has, and checked as an edit
 * would be. A place in a POM a held declaration of unknown version is read from reaches it without
 * a read. At most `limit` places are read for; past that nothing more is marked, and the plan's own
 * check still keeps every held declaration as it is.
 */
export async function placesReachingHolds(
  before: Discovery,
  ports: HoldCheckPorts,
  run: HoldCheckRun & { readonly limit?: number } = {},
): Promise<Set<string>> {
  const limit = run.limit ?? MAX_MARK_PROBES;
  const reaching = new Set<string>();

  if (!holdsAny(before.packages, ports.isHeld)) {
    return reaching;
  }

  const checker = await Checker.start(ports, run);

  if (!checker.holds) {
    return reaching;
  }

  const probes: CheckedEdit[] = [];
  const seen = new Set<string>();

  for (const target of before.changes.versions.values()) {
    const text = before.changes.texts.get(target.location);

    if (seen.has(target.key) || text === undefined) {
      continue;
    }

    seen.add(target.key);

    if (checker.unknownAt(target.location)) {
      reaching.add(target.key);
      continue;
    }

    if (probes.length >= limit) {
      continue;
    }

    probes.push({
      before: text,
      description: target.description,
      edit:
        target.kind === 'property'
          ? { kind: 'setProperty', name: target.name, value: PROBE_VERSION }
          : { dependency: target.dependency, kind: 'setVersion', value: PROBE_VERSION },
      key: target.key,
      location: target.location,
    });
  }

  for (const probe of probes) {
    if (probe.key !== undefined && (await checker.reach([probe]))) {
      reaching.add(probe.key);
    }
  }

  return reaching;
}

function holdsAny(packages: readonly InstalledPackage[], isHeld: HoldCheckPorts['isHeld']) {
  return packages.some((entry) =>
    entry.installs.some((install) => isHeld(install.projectUri, entry.id)),
  );
}

function capitalise(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function joinWords(words: readonly string[]): string {
  return words.length <= 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`;
}
