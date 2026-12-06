import type { InstalledPackage, PackageInstall } from '../shared/model';
import type { Plan, PlanInput, PlannedEdit, PlannedStep } from './changePlan';
import type { WorkspaceFiles } from './files';
import type { PomEdit } from './pomEdit';
import { applyPomEdits } from './pomEdit';
import type { Discovery } from './projects';

/**
 * Whether an edit would move a held declaration, found by asking the resolver itself: the
 * workspace is read again with the edit made in memory, by the same model builder that reads
 * versions for the view (remote POMs from the same answers it keeps until Refresh), and every held
 * declaration's version is compared with what it was. One check, whatever the reason the edit
 * reaches it: a property, a compound version, a parent's management, a BOM imported at a property,
 * a BOM nested in another, a BOM that is a workspace module, a property set from another property.
 *
 * It fails closed: a held declaration whose version cannot be worked out keeps every workspace POM
 * it inherits from (itself included) as it is, since what an edit there does to it cannot be seen.
 */

export interface HoldCheckPorts {
  /** Reads the workspace as discovery does, through the files given. */
  readonly discover: (files: WorkspaceFiles) => Promise<Discovery>;
  readonly files: WorkspaceFiles;
  readonly isHeld: (projectUri: string, id: string) => boolean;
}

interface HeldVersion {
  readonly id: string;
  readonly key: string;
  readonly projectName: string;
  readonly projectUri: string;
  readonly version: string | undefined;
}

/** The text a check writes where it only needs a version to change: one no POM would have. */
export const PROBE_VERSION = '0.0.0-hold-check';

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

function heldVersions(discovery: Discovery, isHeld: HoldCheckPorts['isHeld']): HeldVersion[] {
  return declarations(discovery.packages)
    .filter(({ entry, install }) => isHeld(install.projectUri, entry.id))
    .map(({ entry, install, key }) => ({
      id: entry.id,
      key,
      projectName: install.projectName,
      projectUri: install.projectUri,
      version: install.version,
    }));
}

/** The workspace's files with some POMs' text replaced, read once each for the whole check. */
function overlay(
  files: WorkspaceFiles,
  cache: Map<string, Promise<string | undefined>>,
  texts: ReadonlyMap<string, string>,
): WorkspaceFiles {
  return {
    displayPath: (location) => files.displayPath(location),
    findPoms: (max) => files.findPoms(max),
    isReadable: (location) => files.isReadable(location),
    join: (location, relative) => files.join(location, relative),
    readText: (location, maxCharacters) => {
      const replaced = texts.get(location);

      if (replaced !== undefined) {
        return Promise.resolve(replaced);
      }

      const key = `${location}\u0000${String(maxCharacters)}`;
      let read = cache.get(key);

      if (!read) {
        read = files.readText(location, maxCharacters);
        cache.set(key, read);
      }

      return read;
    },
  };
}

class Checker {
  private readonly cache = new Map<string, Promise<string | undefined>>();
  private readonly held: readonly HeldVersion[];
  /** Workspace POMs a held declaration of unknown version inherits from, each with that hold. */
  private readonly unknown = new Map<string, HeldVersion>();

  public constructor(
    before: Discovery,
    private readonly ports: HoldCheckPorts,
  ) {
    this.held = heldVersions(before, ports.isHeld);

    for (const hold of this.held) {
      if (hold.version !== undefined) {
        continue;
      }

      for (const location of before.changes.lineages.get(hold.projectUri) ?? [hold.projectUri]) {
        if (!this.unknown.has(location)) {
          this.unknown.set(location, hold);
        }
      }
    }
  }

  public get holds(): boolean {
    return this.held.length > 0;
  }

  /** Why these edits, made together, must not be made; undefined when they may. */
  public async refusal(
    edits: readonly {
      readonly before: string;
      readonly edit: PomEdit;
      readonly location: string;
    }[],
    description: string,
  ): Promise<string | undefined> {
    for (const { location } of edits) {
      const hold = this.unknown.get(location);

      if (hold) {
        return `${hold.id} is held in ${hold.projectName}, and its version could not be worked out, so ${description}, in a POM it inherits from, is left as it is.`;
      }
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

    const after = await this.ports.discover(overlay(this.ports.files, this.cache, texts));
    const versions = new Map(
      declarations(after.packages).map(({ install, key }) => [key, install.version]),
    );
    const moved = this.held.find((hold) => versions.get(hold.key) !== hold.version);

    return moved
      ? `${capitalise(description)} would also change ${moved.id}, which is held in ${moved.projectName}, so it is left as it is.`
      : undefined;
  }
}

function editsOf(step: PlannedStep, edit: PlannedEdit) {
  return { before: step.before, edit: edit.edit, location: step.location };
}

/**
 * The places a plan's edits set that a hold keeps as they are, each with why: each edit is checked
 * on its own, so one that reaches a held declaration does not stop the rest.
 */
export async function blockedPlaces(
  steps: readonly PlannedStep[],
  before: Discovery,
  ports: HoldCheckPorts,
  checker = new Checker(before, ports),
): Promise<Map<string, string>> {
  const blocked = new Map<string, string>();

  if (!checker.holds) {
    return blocked;
  }

  for (const step of steps) {
    for (const edit of step.edits) {
      if (edit.key === undefined || blocked.has(edit.key)) {
        continue;
      }

      const refusal = await checker.refusal([editsOf(step, edit)], edit.description);

      if (refusal) {
        blocked.set(edit.key, refusal);
      }
    }
  }

  return blocked;
}

/**
 * Update and Consolidate with holds: planned, each edit checked by reading the workspace again
 * with it made, planned again without the ones that would move a held declaration, and the rest
 * checked together, since two harmless edits could together reach one.
 */
export async function planWithHolds(
  plan: (input: PlanInput) => Plan,
  input: PlanInput,
  before: Discovery,
  ports: HoldCheckPorts,
): Promise<Plan> {
  const held = { ...input, isHeld: ports.isHeld };
  const checker = new Checker(before, ports);
  const first = plan(held);

  if (!checker.holds) {
    return first;
  }

  const blocked = await blockedPlaces(first.steps, before, ports, checker);
  const planned = blocked.size > 0 ? plan({ ...held, blocked }) : first;
  const all = planned.steps.flatMap((step) => step.edits.map((edit) => ({ edit, step })));

  if (all.length < 2) {
    return planned;
  }

  const together = await checker.refusal(
    all.map(({ edit, step }) => editsOf(step, edit)),
    'these edits, made together,',
  );

  if (!together) {
    return planned;
  }

  for (const { edit } of all) {
    if (edit.key !== undefined) {
      blocked.set(edit.key, together);
    }
  }

  return plan({ ...held, blocked });
}

/**
 * The places whose change would move a held declaration, for marking what is held through sharing:
 * each place a declaration's version is set, given a version no POM has, and checked as an edit
 * would be. At most `limit` places are checked; past that nothing more is marked, and the plan's own
 * check still keeps every held declaration as it is.
 */
export async function placesReachingHolds(
  before: Discovery,
  ports: HoldCheckPorts,
  limit = 200,
): Promise<Set<string>> {
  const checker = new Checker(before, ports);
  const reaching = new Set<string>();

  if (!checker.holds) {
    return reaching;
  }

  const places = new Map<string, { readonly description: string; readonly step: PlannedStep }>();

  for (const target of before.changes.versions.values()) {
    const text = before.changes.texts.get(target.location);

    if (places.has(target.key) || text === undefined || places.size >= limit) {
      continue;
    }

    const edit: PomEdit =
      target.kind === 'property'
        ? { kind: 'setProperty', name: target.name, value: PROBE_VERSION }
        : { dependency: target.dependency, kind: 'setVersion', value: PROBE_VERSION };

    places.set(target.key, {
      description: target.description,
      step: {
        before: text,
        displayPath: target.location,
        edits: [
          { affects: target.affects, description: target.description, edit, key: target.key },
        ],
        location: target.location,
      },
    });
  }

  for (const [key, { description, step }] of places) {
    const edit = step.edits[0];

    if (edit && (await checker.refusal([editsOf(step, edit)], description))) {
      reaching.add(key);
    }
  }

  return reaching;
}

function capitalise(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
