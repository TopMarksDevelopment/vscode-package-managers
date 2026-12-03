import { auditInBatches } from '../../../../src/family/extension/auditRun';
import type { AuditRun } from '../../../../src/family/extension/auditRun';
import { auditKey } from '../../../../src/family/extension/auditResults';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { isPlainId, isPlainVersion } from '../shared/coordinates';
import type { InstalledPackage, ProjectSummary } from '../shared/model';
import { assess } from './advisories';
import type { ArtifactVersions, MetadataAnswer } from './repositoryMetadata';
import type { OsvQuery } from './osv';
import { versionGap } from './updates';

/**
 * The most artifacts asked about in the background at once. A repository chooses its dependencies,
 * and each is a request to Maven Central, so a workspace that names a hundred thousand must not
 * become that many requests. The rest are named as not looked up, never as missing.
 */
export const MAX_LOOKUPS = 1000;

const WORKERS = 10;

/**
 * What asking Maven Central about an artifact found: its versions, or why not. An artifact that was
 * not asked about has none, which is `notAsked` and says nothing about it.
 */
export type ArtifactLookup =
  | { readonly listing: ArtifactVersions; readonly status: 'found' }
  | { readonly message: string; readonly status: 'failed' | 'skipped' }
  | { readonly status: 'notFound' }
  | { readonly status: 'pending' };

/** The `groupId:artifactId` of every project of the workspace: internal names, asked of no one. */
function workspaceArtifacts(projects: readonly ProjectSummary[]): Set<string> {
  return new Set(
    projects.flatMap((project) => {
      const [groupId, artifactId] = project.coordinates?.split(':') ?? [];

      return groupId && artifactId ? [`${groupId}:${artifactId}`] : [];
    }),
  );
}

/** A package a request could be made for: plain coordinates, and a version to look up an update for. */
function askable(entry: InstalledPackage): boolean {
  return (
    isPlainId(entry.groupId) &&
    isPlainId(entry.artifactId) &&
    entry.installs.some((install) => versionGap(install.version) === undefined)
  );
}

/** Forgets what was learnt about artifacts no project declares any more. */
export function pruneLookups(
  packages: readonly InstalledPackage[],
  lookups: Map<string, ArtifactLookup>,
): void {
  const ids = new Set(packages.map((entry) => entry.id));

  for (const id of lookups.keys()) {
    if (!ids.has(id)) {
      lookups.delete(id);
    }
  }
}

/**
 * The artifacts to ask Central about. What was found is kept; anything else is asked again, because
 * an artifact may since have been published and a failed request may since have recovered. An
 * artifact that is a project of this workspace is never asked, nor is any when the user's settings
 * say their Maven does not (`blocked`, phrased); those beyond `MAX_LOOKUPS` are recorded, without
 * the network, as not looked up.
 */
export function planLookups(
  packages: readonly InstalledPackage[],
  projects: readonly ProjectSummary[],
  lookups: Map<string, ArtifactLookup>,
  blocked: string | undefined,
): string[] {
  const own = workspaceArtifacts(projects);
  const pending: string[] = [];

  for (const entry of [...packages].sort((left, right) => left.id.localeCompare(right.id))) {
    if (!askable(entry) || lookups.get(entry.id)?.status === 'found') {
      continue;
    }

    if (own.has(entry.id)) {
      lookups.set(entry.id, {
        message: 'It is a project of this workspace, so its name is not sent to Maven Central.',
        status: 'skipped',
      });
    } else if (blocked) {
      lookups.set(entry.id, { message: blocked, status: 'skipped' });
    } else {
      pending.push(entry.id);
    }
  }

  for (const id of pending.slice(MAX_LOOKUPS)) {
    lookups.set(id, {
      message: `Only the first ${String(MAX_LOOKUPS)} artifacts are looked up in the background, so this one was not.`,
      status: 'skipped',
    });
  }

  return pending.slice(0, MAX_LOOKUPS);
}

/** Everything a round of lookups reads and writes, so it can run without VS Code. */
export interface CheckRun {
  /** False once a newer refresh has superseded this one, after which nothing is recorded. */
  readonly isCurrent: () => boolean;
  readonly lookups: Map<string, ArtifactLookup>;
  /** Called after each result is recorded, so the view can show it. */
  readonly onProgress: () => void;
  readonly signal: AbortSignal;
  readonly versions: (groupId: string, artifactId: string) => Promise<MetadataAnswer>;
}

/**
 * Asks Central about each artifact and records the answer. Rejects with an abort error when the
 * signal aborts. Every failure is recorded against the artifact it was about, so none is ever
 * reported as missing, or as up to date, because a request went wrong.
 */
export async function checkArtifacts(run: CheckRun, ids: readonly string[]): Promise<void> {
  if (run.isCurrent()) {
    for (const id of ids) {
      if (run.lookups.get(id)?.status !== 'found') {
        run.lookups.set(id, { status: 'pending' });
      }
    }

    run.onProgress();
  }

  const queue = [...ids];

  await Promise.all(
    Array.from({ length: Math.min(WORKERS, queue.length) }, async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        if (run.signal.aborted) {
          // Cut short, not answered: leave no lookup that reads as still pending.
          if (run.lookups.get(id)?.status === 'pending') {
            run.lookups.delete(id);
          }

          continue;
        }

        const [groupId = '', artifactId = ''] = id.split(':');
        const answer = await run.versions(groupId, artifactId);

        if (run.isCurrent()) {
          run.lookups.set(id, lookupOf(answer));
          run.onProgress();
        }
      }
    }),
  );

  run.signal.throwIfAborted();
}

function lookupOf(answer: MetadataAnswer): ArtifactLookup {
  return answer.kind === 'found'
    ? { listing: answer.listing, status: 'found' }
    : answer.kind === 'notFound'
      ? { status: 'notFound' }
      : { message: answer.reason, status: 'failed' };
}

/**
 * The questions to put to OSV: each version in use, of each artifact **Central lists**, so that only
 * what is public is ever sent (an internal artifact is not on Central, and its name goes to no
 * third party). Only a trusted workspace's artifacts go at all. What was already checked is kept and
 * not asked again; a failed or incomplete answer is asked again.
 */
export function planAudits(
  packages: readonly InstalledPackage[],
  lookups: ReadonlyMap<string, ArtifactLookup>,
  audits: ReadonlyMap<string, AuditResult>,
  trusted: boolean,
): OsvQuery[] {
  if (!trusted) {
    return [];
  }

  return [...packages]
    .filter((entry) => {
      const lookup = lookups.get(entry.id);

      // Central itself, not a mirror: a mirror's or a private repository's word that it holds an
      // artifact does not make its name public.
      return lookup?.status === 'found' && lookup.listing.onCentral;
    })
    .sort((left, right) => left.id.localeCompare(right.id))
    .slice(0, MAX_LOOKUPS)
    .flatMap((entry) =>
      [
        ...new Set(
          entry.installs.flatMap((install) =>
            install.version !== undefined &&
            versionGap(install.version) === undefined &&
            isPlainVersion(install.version)
              ? [install.version]
              : [],
          ),
        ),
      ]
        .filter((version) => audits.get(auditKey(entry.id, version))?.status !== 'checked')
        .map((version) => ({ name: entry.id, version })),
    );
}

export type { AuditRun } from '../../../../src/family/extension/auditRun';

/**
 * Asks OSV about each artifact and version, a batch at a time, by the family's `auditInBatches`,
 * with this ecosystem's own check of a record against a version. Rejects with an abort error when
 * the signal aborts.
 */
export function auditArtifacts(run: AuditRun, queries: readonly OsvQuery[]): Promise<void> {
  return auditInBatches(run, queries, assess, WORKERS);
}
