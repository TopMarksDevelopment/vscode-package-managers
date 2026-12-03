import { isPlainVersion, isSnapshot } from '../shared/coordinates';
import { readXml } from './pomXml';
import type { RepositoryFiles } from './repositoryPoms';
import { artifactPath } from './repositoryPoms';
import type { XmlNode } from './pomXml';
import { compareVersions } from './versions';

/**
 * The versions of an artifact, from the `maven-metadata.xml` each repository serves beside it:
 * Maven Central, or the mirrors and settings repositories the user's own settings name. It is asked
 * under the rules of the POMs: only plain coordinates become a path, no redirect is followed, and
 * the family's time and size limits apply. What comes back is data: it is parsed by the same
 * reader, never run, and never shown as a link.
 */

/**
 * More versions than any artifact has (the most seen on Central is a few thousand), so a list that
 * long is a document made to be slow and is refused whole rather than cut short.
 */
export const MAX_VERSIONS = 20_000;

export interface ArtifactVersions {
  /** Versions that are not plain or are snapshots, left out: counted so they are never silent. */
  readonly ignored: number;
  /** What the file calls the newest, when it is one of `versions`; the update rule does not use it. */
  readonly latest?: string;
  /**
   * Maven Central itself listed it (not a mirror of it): only then is its name public enough to
   * send to OSV, since a mirror or a private repository also serves internal artifacts.
   */
  readonly onCentral: boolean;
  /** What the file calls the newest release, when it is one of `versions`. */
  readonly release?: string;
  /** In Maven's order, oldest first, each once. */
  readonly versions: readonly string[];
}

export type MetadataRead =
  | { readonly listing: ArtifactVersions; readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export type MetadataAnswer =
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'found'; readonly listing: ArtifactVersions }
  | { readonly kind: 'notFound' };

function child(node: XmlNode, name: string): XmlNode | undefined {
  return node.children.find((candidate) => candidate.name === name);
}

/**
 * Reads what a repository (`name`, as messages say it) answered for an artifact. The file must say
 * it is that artifact's (a poisoned answer for another one is not a list of versions), and a list of
 * more than `MAX_VERSIONS` is refused. `onCentral` is false: the caller says where it came from.
 */
export function readMetadata(
  text: string,
  groupId: string,
  artifactId: string,
  name = 'Maven Central',
): MetadataRead {
  const read = readXml(text, 'metadata');

  if (!read.ok) {
    return { ok: false, reason: `${name}'s version list could not be read. ${read.reason}` };
  }

  const { root } = read;

  if (child(root, 'groupId')?.text !== groupId || child(root, 'artifactId')?.text !== artifactId) {
    return { ok: false, reason: `${name} answered for another artifact.` };
  }

  const versioning = child(root, 'versioning');
  const listed = (child(versioning ?? root, 'versions')?.children ?? []).filter(
    (node) => node.name === 'version',
  );

  if (listed.length > MAX_VERSIONS) {
    return {
      ok: false,
      reason: `${name} lists more than ${String(MAX_VERSIONS)} versions of it, which is more than is read.`,
    };
  }

  const kept = new Set<string>();
  let ignored = 0;

  for (const node of listed) {
    if (isPlainVersion(node.text) && !isSnapshot(node.text)) {
      kept.add(node.text);
    } else {
      ignored += 1;
    }
  }

  const versions = [...kept].sort(compareVersions);
  const named = (name: string): string | undefined => {
    const text = versioning ? child(versioning, name)?.text : undefined;

    return text !== undefined && kept.has(text) ? text : undefined;
  };
  const latest = named('latest');
  const release = named('release');

  return {
    listing: {
      ignored,
      onCentral: false,
      versions,
      ...(latest === undefined ? {} : { latest }),
      ...(release === undefined ? {} : { release }),
    },
    ok: true,
  };
}

/**
 * Versions, from the repositories in the route, merged as Maven merges metadata: each version
 * once, in Maven's order. Every repository of the user's own is asked, since each may list versions
 * the others do not; Maven Central itself only when none of them lists the artifact. When one
 * fails, the answer is that failure rather than a list that may be short, so an update is never
 * claimed, or missed, because a request went wrong.
 */
export class RepositoryMetadata {
  public constructor(private readonly files: RepositoryFiles) {}

  public async versions(groupId: string, artifactId: string): Promise<MetadataAnswer> {
    const path = artifactPath(groupId, artifactId);

    if (path === undefined) {
      return { kind: 'failed', reason: 'Its coordinates are not ones that can be asked for.' };
    }

    const listings: ArtifactVersions[] = [];

    // In order, one at a time: a failure ends the lookup there (decision 31), so the name is not
    // passed on after a repository that may only hide it; and Maven Central itself is not asked
    // once a repository of the user's own listed the artifact (decision 34), so an internal name is
    // not sent there, and a public listing cannot mark it as Central's for OSV.
    for (const repository of this.files.route) {
      if (repository.central && listings.length > 0) {
        continue;
      }

      const answer = await this.files.ask(repository, path, 'version list');

      if (answer.kind === 'failed') {
        return answer;
      }

      if (answer.kind === 'found') {
        const read = readMetadata(answer.text, groupId, artifactId, repository.label);

        if (!read.ok) {
          return { kind: 'failed', reason: read.reason };
        }

        listings.push({ ...read.listing, onCentral: repository.central });
      }
    }

    if (listings.length === 0) {
      return { kind: 'notFound' };
    }

    const listing = mergeListings(listings);

    return listing.versions.length > MAX_VERSIONS
      ? {
          kind: 'failed',
          reason: `The repositories list more than ${String(MAX_VERSIONS)} versions of it between them, which is more than is read.`,
        }
      : { kind: 'found', listing };
  }

  public expire(): void {
    this.files.expire();
  }
}

function mergeListings(listings: readonly ArtifactVersions[]): ArtifactVersions {
  const [only] = listings;

  if (listings.length === 1 && only) {
    return only;
  }

  const highest = (values: readonly (string | undefined)[]): string | undefined =>
    values
      .filter((value): value is string => value !== undefined)
      .sort(compareVersions)
      .at(-1);
  const latest = highest(listings.map((listing) => listing.latest));
  const release = highest(listings.map((listing) => listing.release));

  return {
    ignored: listings.reduce((sum, listing) => sum + listing.ignored, 0),
    onCentral: listings.some((listing) => listing.onCentral),
    versions: [...new Set(listings.flatMap((listing) => listing.versions))].sort(compareVersions),
    ...(latest === undefined ? {} : { latest }),
    ...(release === undefined ? {} : { release }),
  };
}
