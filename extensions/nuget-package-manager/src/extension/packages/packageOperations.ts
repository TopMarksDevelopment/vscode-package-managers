import { toErrorMessage } from '../../../../../src/family/extension/sourcePlace';
import type { PackageReference, ProjectSummary } from '../../shared/model';
import type { LoadedMsbuildFile, ProjectContext } from '../projects/packageResolution';
import {
  findCentralVersionDefinition,
  resolveProjectPackages,
  samePackageId,
} from '../projects/packageResolution';
import type { PackageItemName, VersionMetadata } from '../projects/projectEditor';
import {
  addPackageItem,
  removePackageItems,
  setPackageItemVersion,
} from '../projects/projectEditor';
import type { MsbuildDocument, MsbuildItem } from '../projects/projectParser';
import { assertWellFormedMsbuild, parseMsbuildDocument } from '../projects/projectParser';
import { parseVersion, versionsEqual } from './nugetVersion';

/** Installs the package at the version, updating any existing references to it. */
export interface InstallOperation {
  readonly id: string;
  readonly kind: 'install';
  readonly projectLocations: readonly string[];
  readonly version: string;
}

export interface UninstallOperation {
  readonly id: string;
  readonly kind: 'uninstall';
  readonly projectLocations: readonly string[];
}

export type PackageOperation = InstallOperation | UninstallOperation;

export interface PlannedFileChange {
  readonly after: string;
  readonly before: string;
  readonly displayPath: string;
  readonly location: string;
}

export interface OperationPlan {
  readonly changes: readonly PlannedFileChange[];
  /**
   * Every project whose packages change, selected or not: those whose own file is written and those
   * that read a version from a written shared file. Sorted locations.
   */
  readonly changedProjects: readonly string[];
  readonly descriptions: readonly string[];
  /** Projects outside the selection whose package version changes through a shared file. */
  readonly indirectlyAffectedProjects: readonly string[];
  readonly skipped: readonly string[];
  /**
   * `changes` in the groups that must be written together: a project and the central file its
   * reference reads its version from, so stopping between groups never leaves a reference with no
   * version. Files nothing links are a group each.
   */
  readonly steps: readonly (readonly PlannedFileChange[])[];
}

export interface PlanInput {
  readonly contexts: ReadonlyMap<string, ProjectContext>;
  /** The latest discovered projects, used to report indirect effects of shared-file edits. */
  readonly knownProjects: readonly ProjectSummary[];
  readonly operations: readonly PackageOperation[];
}

/** One package item change to a single MSBuild file. */
export type PackageEdit =
  | {
      readonly id: string;
      readonly itemName: PackageItemName;
      readonly kind: 'add';
      readonly metadata?: VersionMetadata;
    }
  | { readonly id: string; readonly itemName: PackageItemName; readonly kind: 'remove' }
  | {
      readonly id: string;
      readonly itemName: PackageItemName;
      readonly kind: 'setVersion';
      readonly metadata: VersionMetadata;
    };

interface WorkingFile {
  after: string;
  readonly before: string;
  readonly displayPath: string;
}

export function planPackageOperations(input: PlanInput): OperationPlan {
  const planner = new Planner(input);

  for (const operation of input.operations) {
    for (const location of operation.projectLocations) {
      const context = input.contexts.get(location);

      if (!context) {
        planner.skipped.push(`${location}: the project could not be found.`);
        continue;
      }

      planner.together(() => {
        if (operation.kind === 'install') {
          planner.planInstall(context, operation);
        } else {
          planner.planUninstall(context, operation);
        }
      });
    }
  }

  return planner.toPlan();
}

class Planner {
  public readonly descriptions: string[] = [];
  public readonly skipped: string[] = [];
  private readonly centralEdits = new Set<string>();
  private readonly changedThroughSharedFiles = new Set<string>();
  private readonly files = new Map<string, WorkingFile>();
  private readonly indirectlyAffected = new Set<string>();
  private readonly selected: ReadonlySet<string>;
  /** Each file's representative among the files that must be written together. */
  private readonly linked = new Map<string, string>();
  /** The files the change being planned reads or edits, or undefined between changes. */
  private touching: string[] | undefined;

  public constructor(private readonly input: PlanInput) {
    this.selected = new Set(input.operations.flatMap((operation) => operation.projectLocations));
  }

  /** Files one change touches are written together, even where an earlier change made the edit. */
  public together(plan: () => void): void {
    this.touching = [];

    try {
      plan();
      const [first, ...rest] = this.touching;

      for (const location of rest) {
        this.linked.set(this.representative(location), this.representative(first ?? location));
      }
    } finally {
      this.touching = undefined;
    }
  }

  public planInstall(context: ProjectContext, operation: InstallOperation): void {
    const { id, version } = operation;
    const project = context.project;
    const resolved = resolveProjectPackages(context);
    const references = resolved.references.filter((reference) => samePackageId(reference.id, id));
    const blocked = references.find((reference) => reference.updateBlockedReason);

    if (blocked?.updateBlockedReason) {
      this.skipped.push(`${project.displayPath}: ${blocked.updateBlockedReason}`);
      return;
    }

    if (!resolved.centralPackageManagement) {
      if (references.length === 0) {
        this.edit(project, {
          id,
          itemName: 'PackageReference',
          kind: 'add',
          metadata: versionMetadata(version),
        });
        this.descriptions.push(`${project.displayPath}: install ${id} ${version}`);
      } else if (!references.every((reference) => isSameVersion(reference.version, version))) {
        this.edit(project, {
          id,
          itemName: 'PackageReference',
          kind: 'setVersion',
          metadata: versionMetadata(version),
        });
        this.descriptions.push(
          `${project.displayPath}: ${references[0]?.id ?? id} ${describeVersions(references)} → ${version}`,
        );
      }

      return;
    }

    if (context.centralPackageFiles.length === 0) {
      this.skipped.push(
        `${project.displayPath}: central package management is enabled but no Directory.Packages.props was found.`,
      );
      return;
    }

    const overrides = references.filter(
      (reference) => reference.versionOrigin === 'versionOverride',
    );
    const globals = references.filter((reference) => reference.versionOrigin === 'global');
    const central = references.filter(
      (reference) =>
        reference.versionOrigin === 'central' || reference.versionOrigin === 'unspecified',
    );

    if (references.length === 0) {
      this.edit(project, { id, itemName: 'PackageReference', kind: 'add' });
      this.descriptions.push(`${project.displayPath}: install ${id}`);
    }

    if (
      overrides.length > 0 &&
      !overrides.every((reference) => isSameVersion(reference.version, version))
    ) {
      this.edit(project, {
        id,
        itemName: 'PackageReference',
        kind: 'setVersion',
        metadata: { name: 'VersionOverride', value: version },
      });
      this.descriptions.push(
        `${project.displayPath}: ${overrides[0]?.id ?? id} override ${describeVersions(overrides)} → ${version}`,
      );
    }

    if (references.length === 0 || central.length > 0) {
      this.planCentralVersion(context, id, version, 'packageVersions');
    }

    if (globals.length > 0) {
      this.planCentralVersion(context, id, version, 'globalPackageReferences');
    }
  }

  public planUninstall(context: ProjectContext, operation: UninstallOperation): void {
    const project = context.project;
    const references = resolveProjectPackages(context).references.filter((reference) =>
      samePackageId(reference.id, operation.id),
    );
    const blocked = references.find((reference) => reference.removeBlockedReason);

    if (references.length === 0) {
      this.skipped.push(`${project.displayPath}: ${operation.id} is not installed.`);
      return;
    }

    if (blocked?.removeBlockedReason) {
      this.skipped.push(`${project.displayPath}: ${blocked.removeBlockedReason}`);
      return;
    }

    this.edit(project, { id: operation.id, itemName: 'PackageReference', kind: 'remove' });
    this.descriptions.push(`${project.displayPath}: remove ${operation.id}`);
  }

  public toPlan(): OperationPlan {
    const changes = [...this.files]
      .filter(([, file]) => file.after !== file.before)
      .map(([location, file]) => ({
        after: file.after,
        before: file.before,
        displayPath: file.displayPath,
        location,
      }));
    const steps = new Map<string, PlannedFileChange[]>();

    for (const change of changes) {
      const step = this.representative(change.location);
      steps.set(step, [...(steps.get(step) ?? []), change]);
    }

    return {
      changes,
      changedProjects: [
        ...new Set([
          ...changes
            .map((change) => change.location)
            .filter((location) => this.input.contexts.has(location)),
          ...this.changedThroughSharedFiles,
        ]),
      ].sort(),
      descriptions: this.descriptions,
      indirectlyAffectedProjects: [...this.indirectlyAffected].sort(),
      skipped: this.skipped,
      steps: [...steps.values()],
    };
  }

  private representative(location: string): string {
    const parent = this.linked.get(location);

    return parent === undefined || parent === location ? location : this.representative(parent);
  }

  private planCentralVersion(
    context: ProjectContext,
    id: string,
    version: string,
    elementName: 'globalPackageReferences' | 'packageVersions',
  ): void {
    const itemName: PackageItemName =
      elementName === 'packageVersions' ? 'PackageVersion' : 'GlobalPackageReference';
    const definition = findCentralVersionDefinition(context, id, elementName);
    const file = definition?.file ?? context.centralPackageFiles[0];
    const key = `${file?.location}\n${itemName}\n${id.toLowerCase()}`;

    // Linked even when an earlier project made this edit, since this project's reference reads it.
    if (file) {
      this.touching?.push(file.location);
    }

    if (!file || this.centralEdits.has(key)) {
      return;
    }

    this.centralEdits.add(key);
    const current = definition?.items[0]?.version;

    if (current && isSameVersion(current, version)) {
      return;
    }

    this.edit(
      file,
      definition
        ? { id, itemName, kind: 'setVersion', metadata: versionMetadata(version) }
        : { id, itemName, kind: 'add', metadata: versionMetadata(version) },
    );
    this.descriptions.push(
      `${file.displayPath}: ${definition?.items[0]?.id ?? id} ${current ?? 'not defined'} → ${version}`,
    );
    this.recordIndirectEffects(file.location, id);
  }

  private recordIndirectEffects(fileLocation: string, id: string): void {
    for (const project of this.input.knownProjects) {
      const affected = project.packages.some(
        (reference) =>
          samePackageId(reference.id, id) && reference.versionFile?.uri === fileLocation,
      );

      if (!affected) {
        continue;
      }

      this.changedThroughSharedFiles.add(project.uri);

      if (!this.selected.has(project.uri)) {
        this.indirectlyAffected.add(project.relativePath);
      }
    }
  }

  private edit(file: LoadedMsbuildFile, delta: PackageEdit): void {
    const working = this.files.get(file.location) ?? {
      after: file.text,
      before: file.text,
      displayPath: file.displayPath,
    };
    const next = applyDelta(working.after, delta);
    verifyPackageEdit(working.after, next, delta, file.displayPath);
    working.after = next;
    this.files.set(file.location, working);
    this.touching?.push(file.location);
  }
}

function applyDelta(text: string, delta: PackageEdit): string {
  switch (delta.kind) {
    case 'add':
      return addPackageItem(text, delta.itemName, delta.id, delta.metadata);
    case 'remove':
      return removePackageItems(text, delta.itemName, delta.id);
    case 'setVersion':
      return setPackageItemVersion(text, delta.itemName, delta.id, delta.metadata);
  }
}

/**
 * Re-parses the edited text with the maintained XML parser and requires the package model to
 * change exactly as intended. A mismatch aborts the operation before anything is written.
 */
export function verifyPackageEdit(
  before: string,
  after: string,
  delta: PackageEdit,
  displayPath: string,
): void {
  try {
    assertWellFormedMsbuild(after);
  } catch (error) {
    throw new Error(`Editing ${displayPath} would produce invalid XML: ${toErrorMessage(error)}`, {
      cause: error,
    });
  }

  const expected = expectedModel(parseMsbuildDocument(before), delta);
  const actual = comparableModel(parseMsbuildDocument(after));

  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Editing ${displayPath} did not produce the expected package change, so it was not saved.`,
    );
  }
}

type ComparableModel = Record<
  'GlobalPackageReference' | 'PackageReference' | 'PackageVersion' | 'properties',
  unknown[]
>;

function expectedModel(document: MsbuildDocument, delta: PackageEdit): ComparableModel {
  const model = comparableModel(document);
  const items = model[delta.itemName] as MsbuildItem[];

  switch (delta.kind) {
    case 'add':
      items.push(
        normalizeItem({
          id: delta.id,
          kind: 'include',
          ...(delta.metadata ? metadataField(delta.metadata) : {}),
        }),
      );
      break;
    case 'remove':
      model[delta.itemName] = items.filter((item) => !samePackageId(item.id, delta.id));
      break;
    case 'setVersion':
      model[delta.itemName] = items.map((item) =>
        samePackageId(item.id, delta.id)
          ? normalizeItem({ ...item, ...metadataField(delta.metadata) })
          : item,
      );
      break;
  }

  return sortModel(model);
}

function comparableModel(document: MsbuildDocument): ComparableModel {
  return sortModel({
    GlobalPackageReference: document.globalPackageReferences.map(normalizeItem),
    PackageReference: document.packageReferences.map(normalizeItem),
    PackageVersion: document.packageVersions.map(normalizeItem),
    properties: [...document.properties],
  });
}

function normalizeItem(item: MsbuildItem): MsbuildItem {
  return {
    condition: item.condition ?? '',
    id: item.id,
    kind: item.kind,
    version: item.version ?? '',
    versionOverride: item.versionOverride ?? '',
  } as MsbuildItem;
}

function sortModel(model: ComparableModel): ComparableModel {
  const sortItems = (items: unknown[]): unknown[] =>
    [...items].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

  return {
    GlobalPackageReference: sortItems(model.GlobalPackageReference),
    PackageReference: sortItems(model.PackageReference),
    PackageVersion: sortItems(model.PackageVersion),
    properties: model.properties,
  };
}

function metadataField(metadata: VersionMetadata): Partial<MsbuildItem> {
  return metadata.name === 'Version'
    ? { version: metadata.value }
    : { versionOverride: metadata.value };
}

function versionMetadata(version: string): VersionMetadata {
  return { name: 'Version', value: version };
}

function isSameVersion(current: string | undefined, target: string): boolean {
  const currentVersion = current ? parseVersion(current) : undefined;
  const targetVersion = parseVersion(target);
  return Boolean(currentVersion && targetVersion && versionsEqual(currentVersion, targetVersion));
}

function describeVersions(references: readonly PackageReference[]): string {
  const versions = [...new Set(references.map((reference) => reference.version ?? 'no version'))];
  return versions.join(', ');
}
