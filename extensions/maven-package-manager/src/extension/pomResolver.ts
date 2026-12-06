import { isRange, isSnapshot } from '../shared/coordinates';
import type { RepositoryPoms } from './repositoryPoms';
import { routeWords } from './repositoryPoms';
import type { WorkspaceFiles } from './files';
import { relativeSegments } from './files';
import type { LoadedPom, ParentLookup, PomResolver } from './pomModel';
import { MAX_POM_CHARACTERS, readPom } from './pomXml';

/** Why a POM read from kept answers alone is missing: it was never asked for. */
export const KEPT_ONLY_MISS = 'It was not read before, and this check asks no repository.';

/** At most this many POMs fetched from the repositories in one refresh. */
export const MAX_REMOTE_POMS = 200;

export type WorkspacePom = LoadedPom | { readonly location: string; readonly reason: string };

/**
 * Remote POMs for one refresh: the rules for whether a repository may be asked, the cap, and each
 * answer read once. `blocked` is the user's own settings saying their Maven asks none (offline).
 */
export class RemotePoms {
  private readonly read = new Map<
    string,
    Promise<{ readonly pom: LoadedPom } | { readonly reason: string }>
  >();
  /** POMs asked for since the phase began: a refresh, or one read of a hold check. */
  private asked = 0;

  public constructor(
    private readonly central: RepositoryPoms,
    private readonly blocked: string | undefined,
    /**
     * Answer only from what was read before, asking no repository: for working out in the
     * background what holds share, which must not send requests of its own.
     */
    private readonly keptOnly = false,
  ) {}

  public get(
    groupId: string,
    artifactId: string,
    version: string,
    declaresRepositories: boolean,
  ): Promise<{ readonly pom: LoadedPom } | { readonly reason: string }> {
    const coordinates = `${groupId}:${artifactId}:${version}`;
    const kept = this.read.get(coordinates);

    if (kept) {
      return kept;
    }

    this.asked += 1;
    const answer = this.fetch(
      groupId,
      artifactId,
      version,
      coordinates,
      declaresRepositories,
      this.asked,
    );
    this.read.set(coordinates, answer);
    return answer;
  }

  /**
   * Starts a phase of its own for the cap: a hold check reads the workspace many times with one set
   * of answers, and each read may ask for as many POMs as one refresh. Answers already read are
   * kept, so they are not asked for again.
   */
  public phase(): void {
    this.asked = 0;
  }

  private async fetch(
    groupId: string,
    artifactId: string,
    version: string,
    coordinates: string,
    declaresRepositories: boolean,
    asked: number,
  ): Promise<{ readonly pom: LoadedPom } | { readonly reason: string }> {
    if (this.blocked) {
      return { reason: this.blocked };
    }

    if (isRange(version)) {
      return { reason: 'Its version is a range, which is not resolved here.' };
    }

    if (isSnapshot(version)) {
      return { reason: 'It is a snapshot, which is not looked up here.' };
    }

    const where = routeWords(this.central.files.route);

    // Counted before asking, so a repository cannot make one refresh ask without end.
    if (asked > MAX_REMOTE_POMS) {
      return {
        reason: `More than ${MAX_REMOTE_POMS} POMs would be fetched from ${where} in one refresh, more than are.`,
      };
    }

    const answer = this.keptOnly
      ? await this.central.kept(groupId, artifactId, version)
      : await this.central.pom(groupId, artifactId, version);

    if (answer === undefined) {
      return { reason: KEPT_ONLY_MISS };
    }

    if (answer.kind === 'notFound') {
      return {
        reason: declaresRepositories
          ? `It is not on ${where}. The POM names repositories of its own, which are never asked.`
          : `It is not on ${where}.`,
      };
    }

    if (answer.kind === 'failed') {
      return { reason: answer.reason };
    }

    const read = readPom(answer.text);

    if (!read.ok) {
      return { reason: `Its POM on ${answer.repository.label} could not be read. ${read.reason}` };
    }

    if (read.pom.artifactId !== artifactId) {
      return { reason: `The POM ${answer.repository.label} gave for it names another artifact.` };
    }

    return {
      pom: {
        document: read.pom,
        source: { coordinates, from: answer.repository.label, kind: 'remote' },
      },
    };
  }
}

/**
 * Finds a POM's parent and a BOM where Maven finds them: a parent at its `relativePath` in the
 * workspace when the coordinates there match, a BOM among the workspace's POMs, and otherwise each
 * in the repositories as data.
 */
export class WorkspacePomResolver implements PomResolver {
  private readonly onDemand = new Map<string, Promise<WorkspacePom | undefined>>();

  public constructor(
    private readonly files: WorkspaceFiles,
    private readonly workspace: ReadonlyMap<string, WorkspacePom>,
    private readonly remote: RemotePoms,
  ) {}

  public async parentOf(pom: LoadedPom): Promise<ParentLookup> {
    const reference = pom.document.parent;

    if (!reference) {
      return { kind: 'none' };
    }

    const { artifactId, groupId, version } = reference;

    if (!groupId || !artifactId || !version) {
      return {
        kind: 'unavailable',
        reason: 'Its parent is not read: the reference lacks a groupId, artifactId or version.',
      };
    }

    const wanted = `${groupId}:${artifactId}:${version}`;

    if (pom.source.kind === 'workspace') {
      const explicit = reference.relativePath !== undefined;
      const written = reference.relativePath ?? '../pom.xml';

      if (written !== '') {
        const local = await this.localParent(pom.source.location, written);

        if (local.kind === 'outside') {
          // Written out by the author, the parent is said to be there: it is named, not replaced by
          // a download that may be another file. The default goes on to Central, as Maven goes on
          // to its repositories when nothing matching is there.
          if (explicit) {
            return {
              kind: 'unavailable',
              reason: `Its parent ${wanted} is not read: its relativePath (${written}) leads outside the workspace.`,
            };
          }
        } else if (local.kind === 'found') {
          if (matches(local.pom, groupId, artifactId, version)) {
            return { kind: 'found', pom: local.pom };
          }

          if (explicit) {
            const parentNote = `Its relativePath (${written}) points at a POM that is not its parent ${wanted}, so the parent is looked for in the repositories, as Maven does.`;
            const remote = await this.fromCentral(groupId, artifactId, version, pom);

            return 'pom' in remote
              ? { kind: 'found', note: parentNote, pom: remote.pom }
              : { kind: 'unavailable', reason: `${parentNote} ${remote.reason}` };
          }
        }
      }
    }

    const remote = await this.fromCentral(groupId, artifactId, version, pom);

    return 'pom' in remote
      ? { kind: 'found', pom: remote.pom }
      : { kind: 'unavailable', reason: `Its parent ${wanted} could not be read. ${remote.reason}` };
  }

  public async bom(
    groupId: string,
    artifactId: string,
    version: string,
  ): Promise<{ readonly pom: LoadedPom } | { readonly reason: string }> {
    // A BOM that is a module of the reactor is read from it, not installed first (seen).
    for (const candidate of this.workspace.values()) {
      if ('document' in candidate && matches(candidate, groupId, artifactId, version)) {
        return { pom: candidate };
      }
    }

    return this.remote.get(groupId, artifactId, version, false);
  }

  private fromCentral(
    groupId: string,
    artifactId: string,
    version: string,
    child: LoadedPom,
  ): Promise<{ readonly pom: LoadedPom } | { readonly reason: string }> {
    if ([groupId, artifactId, version].some((part) => part.includes('${'))) {
      return Promise.resolve({
        reason:
          'Its coordinates use a property, which is not worked out for a POM outside the workspace.',
      });
    }

    return this.remote.get(groupId, artifactId, version, child.document.declaresRepositories);
  }

  private async localParent(
    from: string,
    written: string,
  ): Promise<
    | { readonly kind: 'found'; readonly pom: LoadedPom }
    | { readonly kind: 'missing' }
    | { readonly kind: 'outside' }
  > {
    const relative = relativeSegments(written);

    if (relative === undefined) {
      return { kind: 'outside' };
    }

    // A folder means its pom.xml, as Maven reads it.
    const location = this.files.join(
      from,
      /\.xml$/iu.test(relative) ? relative : `${relative.replace(/\/+$/u, '')}/pom.xml`,
    );

    if (!(await this.files.isReadable(location))) {
      return { kind: 'outside' };
    }

    const pom = this.workspace.get(location) ?? (await this.readOnDemand(location));

    return pom && 'document' in pom ? { kind: 'found', pom } : { kind: 'missing' };
  }

  /** A parent that discovery did not list (under `src/`, say) is still read when one names it. */
  private readOnDemand(location: string): Promise<WorkspacePom | undefined> {
    let pending = this.onDemand.get(location);

    if (!pending) {
      pending = this.files.readText(location, MAX_POM_CHARACTERS + 1).then((text) => {
        if (text === undefined) {
          return undefined;
        }

        const read = readPom(text);
        return read.ok
          ? { document: read.pom, source: { kind: 'workspace' as const, location } }
          : { location, reason: read.reason };
      });
      this.onDemand.set(location, pending);
    }

    return pending;
  }
}

/** The parent is the POM whose coordinates, its own or its parent's, are the reference's as written. */
function matches(pom: LoadedPom, groupId: string, artifactId: string, version: string): boolean {
  const document = pom.document;

  return (
    (document.groupId ?? document.parent?.groupId) === groupId &&
    document.artifactId === artifactId &&
    (document.version ?? document.parent?.version) === version
  );
}
