import type { UserInteraction } from '../../../../src/family/extension/userInteraction';
import type { InstalledPackage, PackageInstall } from '../shared/model';
import type { Plan, PlanInput, PlannedEdit, PlannedStep } from './changePlan';
import type { WorkspaceFiles } from './files';
import { installKey } from './placement';
import type { PomEdit } from './pomEdit';
import { applyPomEdits } from './pomEdit';
import { KEPT_ONLY_MISS, RemotePoms } from './pomResolver';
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
 * It fails closed. A held declaration whose version cannot be worked out, or whose project's model
 * has a parent or BOM that could not be read (not there, a failure, offline, the cap, a check that
 * asks no repository), is of unknown version: every workspace POM its model was read from (its
 * own, its parents, each workspace BOM it imports and theirs in turn) is kept as it is, since what
 * an edit there does to it cannot be seen. A held declaration counts as moved when its version
 * changes or is lost, when it is no longer declared, when its model comes to be read from other
 * POMs, or when the parents and BOMs that cannot be read change. Offline, this keeps more as it is
 * than a hold needs, by design.
 *
 * The first read is of the workspace as it is, through the same path every later read takes, so
 * each held version is compared with one read the same way.
 */

export interface HoldCheckPorts {
  /**
   * Reads the workspace as discovery does, through the files given; with `only`, building the
   * models of those projects alone (the ones with a hold), which is all a check compares.
   */
  readonly discover: (files: WorkspaceFiles, only?: ReadonlySet<string>) => Promise<Discovery>;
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
    discover: (overlaid, only) => {
      // Each read may ask for as many remote POMs as a refresh; answers already read are kept.
      reuse.remote.phase();
      return discoverProjects(overlaid, { central, reuse, settings, ...(only ? { only } : {}) });
    },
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
  /** The parents and BOMs its project's model could not read, with why, sorted. */
  readonly unreadable: readonly string[];
  readonly version: string | undefined;
}

/** A held declaration as named in a reason. */
type NamedHold = Pick<HeldVersion, 'id' | 'projectName' | 'projectUri'>;

/**
 * What a set of edits would do to the holds, when anything: `moved`, the holds it changes;
 * `unknown`, a hold of unknown version whose POMs it edits; `unreadable`, holds whose model it
 * leaves with a parent or BOM that cannot be read; `unchecked`, edits the editor refuses, which
 * cannot be read again to be checked.
 */
export type Reach =
  | { readonly holds: readonly NamedHold[]; readonly kind: 'moved' }
  | { readonly holds: readonly NamedHold[]; readonly kind: 'unknown'; readonly why?: string }
  | { readonly holds: readonly NamedHold[]; readonly kind: 'unreadable'; readonly why: string }
  | { readonly holds: readonly NamedHold[]; readonly kind: 'unchecked'; readonly why: string };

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

/** A hold's identity in the marks: its project and artifact. */
export function holdId(projectUri: string, id: string): string {
  return `${projectUri}\u0000${id}`;
}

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

function unreadableBy(discovery: Discovery, projectUri: string): readonly string[] {
  return discovery.changes.unreadable.get(projectUri) ?? [];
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
      unreadable: unreadableBy(discovery, install.projectUri),
      version: install.version,
    }));
}

function isUnknown(hold: HeldVersion): boolean {
  return hold.version === undefined || hold.unreadable.length > 0;
}

/** Why a hold's version is unknown, in words, when it is for want of a parent or BOM. */
function unknownWhy(hold: HeldVersion): string | undefined {
  const [first] = hold.unreadable;

  return first === undefined
    ? undefined
    : first.includes(KEPT_ONLY_MISS)
      ? `${first} The marks are worked out from what was read before`
      : first;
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

/** The longest the check works without giving the extension host a turn, roughly. */
const SLICE_MS = 20;

/** Lets other work in the extension host run between reads of the workspace. */
function yieldToHost(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

class Checker {
  private readonly cache = new Map<string, Promise<unknown>>();
  /** Workspace POMs a held declaration of unknown version was read from, each with those holds. */
  private readonly unknown = new Map<string, HeldVersion[]>();

  private constructor(
    private readonly held: readonly HeldVersion[],
    private readonly ports: HoldCheckPorts,
    private readonly run: HoldCheckRun,
    private readonly only: ReadonlySet<string>,
    baseline: Discovery,
  ) {
    for (const hold of held) {
      if (isUnknown(hold)) {
        for (const location of consultedBy(baseline, hold.projectUri)) {
          this.unknown.set(location, [...(this.unknown.get(location) ?? []), hold]);
        }
      }
    }
  }

  /**
   * A checker for the workspace as it is now, read once through the check's own path. Only the
   * projects with a hold (in `packages`, as last read) have their models built, in every read.
   */
  public static async start(
    ports: HoldCheckPorts,
    run: HoldCheckRun,
    packages: readonly InstalledPackage[],
  ): Promise<Checker> {
    const only = new Set(
      packages.flatMap((entry) =>
        entry.installs.flatMap((install) =>
          ports.isHeld(install.projectUri, entry.id) ? [install.projectUri] : [],
        ),
      ),
    );
    const cache = new Map<string, Promise<unknown>>();
    const baseline = await Checker.read(ports, run, overlay(ports.files, cache, new Map()), only);
    const checker = new Checker(heldVersions(baseline, ports.isHeld), ports, run, only, baseline);

    for (const [key, value] of cache) {
      checker.cache.set(key, value);
    }

    return checker;
  }

  private static async read(
    ports: HoldCheckPorts,
    run: HoldCheckRun,
    files: WorkspaceFiles,
    only: ReadonlySet<string>,
  ): Promise<Discovery> {
    if (run.signal?.aborted) {
      throw new HoldCheckStopped();
    }

    await yieldToHost();

    if (run.signal?.aborted) {
      throw new HoldCheckStopped();
    }

    const discovery = await ports.discover(files, only);
    run.onRead?.();

    if (run.signal?.aborted) {
      throw new HoldCheckStopped();
    }

    return discovery;
  }

  public get holds(): boolean {
    return this.held.length > 0;
  }

  /** The held declarations of unknown version a POM is read for; none when it is read for none. */
  public unknownAt(location: string): readonly HeldVersion[] {
    return this.unknown.get(location) ?? [];
  }

  /** What these edits, made together, would do to the holds; undefined when nothing. */
  public async reach(edits: readonly CheckedEdit[]): Promise<Reach | undefined> {
    for (const { location } of edits) {
      const holds = this.unknownAt(location);
      const [first] = holds;

      if (first) {
        const why = unknownWhy(first);
        return why === undefined ? { holds, kind: 'unknown' } : { holds, kind: 'unknown', why };
      }
    }

    if (edits.length === 0) {
      return undefined;
    }

    const texts = new Map<string, string>();
    const byLocation = new Map<string, CheckedEdit[]>();

    for (const edit of edits) {
      const here = byLocation.get(edit.location) ?? [];
      here.push(edit);
      byLocation.set(edit.location, here);
    }

    let slice = Date.now();

    for (const [location, here] of byLocation) {
      // Hundreds of POMs are edited in an Update all; the host gets a turn every few of them.
      if (Date.now() - slice > SLICE_MS) {
        await yieldToHost();
        slice = Date.now();
      }

      const applied = applyPomEdits(
        here[0]?.before ?? '',
        here.map((edit) => edit.edit),
      );

      // What the editor refuses cannot be read again with the edit made, so it is not checked
      // and is not made.
      if (!applied.ok) {
        return { holds: [], kind: 'unchecked', why: applied.reason };
      }

      texts.set(location, applied.text);
    }

    const after = await Checker.read(
      this.ports,
      this.run,
      overlay(this.ports.files, this.cache, texts),
      this.only,
    );
    const versions = new Map(
      declarations(after.packages).map(({ install, key }) => [key, install.version]),
    );
    const unreadable: { readonly hold: HeldVersion; readonly why: string }[] = [];
    const moved: HeldVersion[] = [];

    for (const hold of this.held) {
      const now = unreadableBy(after, hold.projectUri);
      const lost = now.find((reason) => !hold.unreadable.includes(reason));

      if (lost !== undefined) {
        unreadable.push({ hold, why: lost });
      } else if (
        !versions.has(hold.key) ||
        versions.get(hold.key) !== hold.version ||
        consultedKey(after, hold.projectUri) !== hold.consulted ||
        now.join('\u0000') !== hold.unreadable.join('\u0000')
      ) {
        moved.push(hold);
      }
    }

    const [first] = unreadable;

    if (first) {
      return { holds: unreadable.map((entry) => entry.hold), kind: 'unreadable', why: first.why };
    }

    return moved.length > 0 ? { holds: moved, kind: 'moved' } : undefined;
  }

  /**
   * The groups of `edits` that reach a hold, each with what it does, found by splitting in halves:
   * a half that reaches one is split again, down to the edit alone; when neither half does, the
   * edits reach it only together, and those are found by `culprits`. `edits` must reach one, as
   * `reach` says. Independent edits are found in about two reads each per halving.
   */
  public async groups(
    edits: readonly CheckedEdit[],
    reach: Reach,
  ): Promise<{ readonly edits: readonly CheckedEdit[]; readonly reach: Reach }[]> {
    if (edits.length <= 1) {
      return [{ edits, reach }];
    }

    const middle = Math.floor(edits.length / 2);
    const halves = [edits.slice(0, middle), edits.slice(middle)];
    const found: { readonly edits: readonly CheckedEdit[]; readonly reach: Reach }[] = [];
    let either = false;

    for (const half of halves) {
      const reached = await this.reach(half);

      if (reached) {
        either = true;
        found.push(...(await this.groups(half, reached)));
      }
    }

    if (!either) {
      const together = await this.culprits(edits);
      found.push({ edits: together, reach: (await this.reach(together)) ?? reach });
    }

    return found;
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
  const [hold] = reach.holds;
  const [first = 'this edit', ...others] = descriptions;
  const edit =
    others.length === 0
      ? capitalise(first)
      : `${capitalise(first)}, made together with ${joinWords(others)},`;
  const neither =
    others.length === 0 ? 'it is not' : others.length === 1 ? 'neither is' : 'none is';
  const held = hold ? `${hold.id}, which is held in ${hold.projectName}` : 'a held artifact';

  switch (reach.kind) {
    case 'unknown': {
      const why =
        reach.why === undefined
          ? 'its version could not be worked out'
          : `what sets its version could not all be read (${trimStop(reach.why)}), so its version is not known for certain`;
      const until =
        reach.why === undefined
          ? ''
          : ', even if it would not move it, until what is missing can be read';
      return `${hold?.id ?? 'An artifact'} is held in ${hold?.projectName ?? 'a project'}, and ${why}. ${edit} is in a POM it is read from, so ${neither} made${until}.`;
    }
    case 'unreadable':
      return `${edit} would leave ${hold?.id ?? 'a held artifact'}, held in ${hold?.projectName ?? 'a project'}, read with a parent or BOM that cannot be read (${trimStop(reach.why)}), so what it does to it is not known, and ${neither} made.`;
    case 'unchecked':
      return `${edit} could not be checked against the holds (${trimStop(reach.why)}), so ${neither} made.`;
    case 'moved':
      return `${edit} would also change ${held}, so ${neither} made.`;
  }
}

/**
 * The places a held declaration's version is set, each with the hold: an edit there moves it, so
 * it is kept as it is without a read.
 */
function heldPlaces(input: PlanInput, isHeld: HoldCheckPorts['isHeld']): Map<string, string> {
  const blocked = new Map<string, string>();

  for (const entry of input.packages) {
    for (const install of entry.installs) {
      if (!isHeld(install.projectUri, entry.id)) {
        continue;
      }

      const target = input.changes.versions.get(installKey(entry.id, install));

      if (target && !blocked.has(target.key)) {
        blocked.set(
          target.key,
          heldBackReason(
            {
              holds: [
                { id: entry.id, projectName: install.projectName, projectUri: install.projectUri },
              ],
              kind: 'moved',
            },
            [target.description],
          ),
        );
      }
    }
  }

  return blocked;
}

/**
 * Update and Consolidate with holds. A place a held declaration's version is set, and a POM a held
 * declaration of unknown version is read from, are kept as they are without a read. The rest of
 * the plan's edits are checked together, which is one read when they reach no hold. When they do,
 * halving finds the edits that reach one, alone or together, and then the rest are checked again
 * for more; only those found are kept as they are, the plan is made again without them, and the
 * new plan is checked the same way.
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

  const checker = await Checker.start(ports, run, input.packages);

  if (!checker.holds) {
    return plan(held);
  }

  const blocked = heldPlaces(input, ports.isHeld);

  for (;;) {
    const planned = plan({ ...held, blocked });
    let edits = checkedEdits(planned.steps);
    let preBlocked = false;

    for (const edit of edits) {
      const [hold] = checker.unknownAt(edit.location);

      if (hold && edit.key !== undefined && !blocked.has(edit.key)) {
        blocked.set(
          edit.key,
          heldBackReason((await checker.reach([edit])) ?? { holds: [hold], kind: 'unknown' }, [
            edit.description,
          ]),
        );
        preBlocked = true;
      }
    }

    if (preBlocked) {
      continue;
    }

    let reach = await checker.reach(edits);

    if (!reach) {
      return planned;
    }

    let added = false;

    // Every group found is kept as it is, and what is left is checked again for more before the
    // plan is made again: two edits found apart may still reach a hold together.
    while (reach) {
      const found = await checker.groups(edits, reach);

      for (const { edits: culprits, reach: why } of found) {
        if (culprits.some((edit) => edit.key === undefined)) {
          // Every edit Update and Consolidate plan sets a place, so each found can be kept as it
          // is; one that could not would make the loop endless, so the change is refused.
          throw new Error(heldBackReason(why, [...new Set(culprits.map((e) => e.description))]));
        }

        for (const edit of culprits) {
          if (edit.key === undefined || blocked.has(edit.key)) {
            continue;
          }

          const others = culprits
            .filter((other) => other !== edit)
            .map((other) => other.description);
          blocked.set(edit.key, heldBackReason(why, [edit.description, ...new Set(others)]));
          added = true;
        }
      }

      const culprits = new Set(found.flatMap((group) => group.edits));
      edits = edits.filter((edit) => !culprits.has(edit));
      reach = await checker.reach(edits);
    }

    // Planned again although kept as it is: a plan that sets a held declaration by choice (an
    // Install of a version), which a hold does not stop.
    if (!added) {
      return planned;
    }
  }
}

/**
 * Update and Consolidate's check, in a notification with Cancel, since each check reads the
 * workspace again. Cancel stops it before its next read, and a check that ends after Cancel is
 * dropped: undefined, and nothing is changed.
 */
export async function planHeldWithProgress(
  ui: Pick<UserInteraction, 'withProgress'>,
  title: string,
  plan: (input: PlanInput) => Plan,
  input: PlanInput,
  ports: HoldCheckPorts,
): Promise<Plan | undefined> {
  const abort = new AbortController();
  let wasCancelled = (): boolean => false;

  try {
    const planned = await ui.withProgress(
      `${title}: checking holds`,
      (cancelled) => {
        wasCancelled = cancelled;
        return planWithHolds(plan, input, ports, {
          onRead: () => {
            if (cancelled()) {
              abort.abort();
            }
          },
          signal: abort.signal,
        });
      },
      { cancellable: true },
    );

    return wasCancelled() || abort.signal.aborted ? undefined : planned;
  } catch (error) {
    if (error instanceof HoldCheckStopped) {
      return undefined;
    }

    throw error;
  }
}

/**
 * The places whose change would move a held declaration, for marking what is held through sharing,
 * each with the holds it reaches (see `holdId`), so a released hold's marks can go at once: each
 * place a declaration's version is set, given a version no POM has, and checked as an edit would
 * be. A place in a POM a held declaration of unknown version is read from reaches it without a
 * read. At most `limit` places are read for; past that nothing more is marked, and the plan's own
 * check still keeps every held declaration as it is.
 */
export async function placesReachingHolds(
  before: Discovery,
  ports: HoldCheckPorts,
  run: HoldCheckRun & { readonly limit?: number } = {},
): Promise<Map<string, ReadonlySet<string>>> {
  const limit = run.limit ?? MAX_MARK_PROBES;
  const reaching = new Map<string, ReadonlySet<string>>();
  const mark = (key: string, holds: readonly NamedHold[]): void => {
    reaching.set(
      key,
      new Set([
        ...(reaching.get(key) ?? []),
        ...holds.map((hold) => holdId(hold.projectUri, hold.id)),
      ]),
    );
  };

  if (!holdsAny(before.packages, ports.isHeld)) {
    return reaching;
  }

  const checker = await Checker.start(ports, run, before.packages);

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
    const unknown = checker.unknownAt(target.location);

    if (unknown.length > 0) {
      mark(target.key, unknown);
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
    const reach = probe.key === undefined ? undefined : await checker.reach([probe]);

    if (reach && probe.key !== undefined) {
      mark(probe.key, reach.holds);
    }
  }

  return reaching;
}

/** The marks without a released hold's: what reached only that hold is no longer marked. */
export function withoutHold(
  reaching: ReadonlyMap<string, ReadonlySet<string>>,
  released: { readonly id: string; readonly projectUris: readonly string[] },
): Map<string, ReadonlySet<string>> {
  const gone = new Set(released.projectUris.map((uri) => holdId(uri, released.id)));
  const kept = new Map<string, ReadonlySet<string>>();

  for (const [key, holds] of reaching) {
    const left = new Set([...holds].filter((hold) => !gone.has(hold)));

    if (left.size > 0) {
      kept.set(key, left);
    }
  }

  return kept;
}

function holdsAny(packages: readonly InstalledPackage[], isHeld: HoldCheckPorts['isHeld']) {
  return packages.some((entry) =>
    entry.installs.some((install) => isHeld(install.projectUri, entry.id)),
  );
}

function capitalise(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function trimStop(text: string): string {
  return text.replace(/\.\s*$/u, '');
}

function joinWords(words: readonly string[]): string {
  return words.length <= 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`;
}
