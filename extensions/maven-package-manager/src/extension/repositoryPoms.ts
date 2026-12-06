import { ConcurrencyLimiter } from '../../../../src/family/extension/concurrency';
import type { HttpClient } from '../../../../src/family/extension/http';
import { isPlainId, isPlainVersion } from '../shared/coordinates';
import { askRepository, mavenCentral } from './repositories';
import type { RemoteRepository, RepositoryAnswer } from './repositories';

export { CENTRAL_HOST, CENTRAL_URL } from './repositories';

/** A few at a time: a reactor's parents and BOMs are asked when the view loads. */
const CONCURRENCY = 6;

/** What asking the repositories for a file found, and, when found, which repository has it. */
export type PomAnswer =
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'found'; readonly repository: RemoteRepository; readonly text: string }
  | { readonly kind: 'notFound' };

/** The path of a file below a repository, or undefined for coordinates that may not become one. */
export function artifactPath(
  groupId: string,
  artifactId: string,
  version?: string,
): string | undefined {
  if (!isPlainId(groupId) || !isPlainId(artifactId)) {
    return undefined;
  }

  const folder = `${groupId.replaceAll('.', '/')}/${artifactId}/`;

  if (version === undefined) {
    return `${folder}maven-metadata.xml`;
  }

  return isPlainVersion(version) ? `${folder}${version}/${artifactId}-${version}.pom` : undefined;
}

/**
 * The 401s and 403s each repository answered since the last Refresh, and a 404 from one asked
 * without the credential it would have had, for its Sources row: a refusal is marked, never read as
 * "not found", and forgotten on Refresh and when trust changes.
 */
export class RepositoryHealth {
  private readonly denied = new Map<string, string>();
  private cleared = 0;

  /**
   * Taken when a request is sent and handed back to `record`, so an answer to a request sent before
   * the last `clear` (Refresh, or trust granted, which changes the credential sent) is not marked
   * on a row that now describes another request.
   */
  public get generation(): number {
    return this.cleared;
  }

  public record(
    repository: RemoteRepository,
    answer: RepositoryAnswer,
    generation = this.cleared,
  ): void {
    if (generation === this.cleared && answer.kind === 'failed' && answer.denied !== undefined) {
      this.denied.set(repository.key, answer.reason);
    }
  }

  public answered(key: string): string | undefined {
    return this.denied.get(key);
  }

  public clear(): void {
    this.denied.clear();
    this.cleared += 1;
  }
}

/**
 * Asks the repositories the user's settings name (Central alone when they name none) for one file
 * each, keeping each repository's answer until Refresh. A failure is not kept, so the next read asks
 * again.
 */
export class RepositoryFiles {
  private readonly answers = new Map<string, Promise<RepositoryAnswer>>();
  private readonly limiter = new ConcurrencyLimiter(CONCURRENCY);
  private repositories: readonly RemoteRepository[] = [mavenCentral()];

  public constructor(
    private readonly http: HttpClient,
    public readonly health = new RepositoryHealth(),
  ) {}

  /** The repositories asked, in order, from the user's settings as last read. */
  public get route(): readonly RemoteRepository[] {
    return this.repositories;
  }

  public setRoute(repositories: readonly RemoteRepository[]): void {
    this.repositories = repositories;
  }

  public expire(): void {
    this.answers.clear();
    this.health.clear();
  }

  /** The answer kept (or being asked for) for one path, without asking: undefined when none is. */
  public kept(repository: RemoteRepository, path: string): Promise<RepositoryAnswer> | undefined {
    return this.answers.get(`${repository.fingerprint} ${path}`);
  }

  /** One repository's answer for one path, asked once until Refresh unless it failed. */
  public ask(
    repository: RemoteRepository,
    path: string,
    what: 'POM' | 'version list',
  ): Promise<RepositoryAnswer> {
    // The fingerprint holds the address and credential, so a changed setting is asked afresh.
    const key = `${repository.fingerprint} ${path}`;
    const kept = this.answers.get(key);

    if (kept) {
      return kept;
    }

    const generation = this.health.generation;
    const answer = this.limiter.run(async () => {
      const settled = await askRepository(this.http, repository, path, what);

      this.health.record(repository, settled, generation);
      return settled;
    });

    this.answers.set(key, answer);
    void answer.then((settled) => {
      if (settled.kind === 'failed' && this.answers.get(key) === answer) {
        this.answers.delete(key);
      }
    });

    return answer;
  }
}

/**
 * POMs, from the repositories in Maven's order (M2): the first that has it gives it. Only a plain
 * "not there" passes the coordinates on to the next; the first failure ends the lookup and is the
 * answer, never "not found". Maven itself would ask the next repository after a failure; this view
 * does not, so a name a repository of the user's own may hold is not sent on.
 */
export class RepositoryPoms {
  public constructor(public readonly files: RepositoryFiles) {}

  public async pom(groupId: string, artifactId: string, version: string): Promise<PomAnswer> {
    const path = artifactPath(groupId, artifactId, version);

    if (path === undefined) {
      return { kind: 'failed', reason: 'Its coordinates are not ones that can be asked for.' };
    }

    for (const repository of this.files.route) {
      const answer = await this.files.ask(repository, path, 'POM');

      if (answer.kind === 'found') {
        return { kind: 'found', repository, text: answer.text };
      }

      // Only a plain "not there" from a repository that was sent its credential (or has none)
      // passes the coordinates on. A refusal, a 410, a 500, a redirect or no answer at all does not
      // say the POM is elsewhere, so the lookup ends, as the version-list lookup does; a 404 from
      // one asked without the credential it would have had is such a failure too.
      if (answer.kind === 'failed') {
        return { kind: 'failed', reason: answer.reason };
      }
    }

    return { kind: 'notFound' };
  }

  /**
   * The POM from the answers kept until Refresh alone, in the same order, asking nothing: undefined
   * when a repository the lookup would reach has no answer kept.
   */
  public async kept(
    groupId: string,
    artifactId: string,
    version: string,
  ): Promise<PomAnswer | undefined> {
    const path = artifactPath(groupId, artifactId, version);

    if (path === undefined) {
      return { kind: 'failed', reason: 'Its coordinates are not ones that can be asked for.' };
    }

    for (const repository of this.files.route) {
      const pending = this.files.kept(repository, path);

      if (!pending) {
        return undefined;
      }

      const answer = await pending;

      if (answer.kind === 'found') {
        return { kind: 'found', repository, text: answer.text };
      }

      if (answer.kind === 'failed') {
        return { kind: 'failed', reason: answer.reason };
      }
    }

    return { kind: 'notFound' };
  }

  public expire(): void {
    this.files.expire();
  }
}

/** Where a file was looked for, in words: "Maven Central", or the ids of the repositories. */
export function routeWords(route: readonly RemoteRepository[]): string {
  if (route.length === 1 && route[0]?.central) {
    return 'Maven Central';
  }

  const names = route.map((repository) => repository.label);

  return names.length === 1
    ? (names[0] ?? 'no repository')
    : `any of ${names.slice(0, -1).join(', ')} or ${names.at(-1) ?? ''}`;
}
