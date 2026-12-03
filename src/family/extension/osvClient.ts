import { ConcurrencyLimiter, raceAbort } from './concurrency';
import type { HttpClient } from './http';
import { isAdvisoryId } from './osvRecords';
import type { Advisory } from './osvRecords';
import { toErrorMessage } from './sourcePlace';

/**
 * Where advisories come from. It is not a setting, and no repository, workspace or registry can
 * name another: OSV is asked about a package by name and version, and by nothing else.
 */
const OSV = 'https://api.osv.dev';

/** OSV answers up to a thousand questions at once; far fewer keeps each answer small. */
export const OSV_BATCH_SIZE = 100;

/** The most ids read for one package and version; an answer may be of any length. */
const MAX_IDS = 200;

const MAX_PARALLEL_REQUESTS = 10;

export interface OsvQuery {
  readonly name: string;
  readonly version: string;
}

/**
 * What OSV said of one question. `incomplete` is an answer that cannot be taken as the whole: it has
 * a further page, an id that could not be one, or more ids than are read. The package is then
 * unchecked, never "no vulnerabilities".
 */
export type OsvAnswer = { readonly ids: readonly string[] } | { readonly incomplete: true };

/** What the client needs of an ecosystem that its records do not already say. */
export interface OsvBinding {
  /** OSV's name for it (`crates.io`, `Go`), sent with every question. */
  readonly ecosystem: string;
  /** What a question is about, in the plural, for the one message that says how many fit in a batch. */
  readonly packages: string;
  /** The ecosystem's reader of a record, which holds the rules for its names and versions. */
  readonly parseAdvisory: (value: unknown, expectedId: string) => Advisory | undefined;
  /** The version as OSV's records spell it, when that is not how the manager writes it. */
  readonly questionVersion?: (version: string) => string;
}

/**
 * OSV as the advisory check reads it: `POST /v1/querybatch` for the ids that apply to each package
 * and version, then `GET /v1/vulns/{id}` for each distinct id, kept until `expire` (Refresh). Only
 * names and versions are sent, no credential and no path.
 */
export class OsvClient {
  private readonly advisories = new Map<string, Promise<Advisory>>();
  private readonly base: string;
  private readonly limiter = new ConcurrencyLimiter(MAX_PARALLEL_REQUESTS);

  public constructor(
    private readonly http: HttpClient,
    private readonly binding: OsvBinding,
    options: { readonly base?: string } = {},
  ) {
    this.base = (options.base ?? OSV).replace(/\/+$/u, '');
  }

  /**
   * One answer for each question, in order, from one request of at most `OSV_BATCH_SIZE`. A caller
   * with more asks in several, so that one that fails leaves unchecked only the packages it was
   * about. Rejects when OSV cannot be asked or answers nonsense.
   */
  public async query(queries: readonly OsvQuery[], signal?: AbortSignal): Promise<OsvAnswer[]> {
    if (queries.length > OSV_BATCH_SIZE) {
      throw new RangeError(
        `At most ${String(OSV_BATCH_SIZE)} ${this.binding.packages} are asked about at once.`,
      );
    }

    const spell = this.binding.questionVersion ?? ((version: string) => version);
    const response = await this.limiter.run(() =>
      this.http(`${this.base}/v1/querybatch`, {
        body: JSON.stringify({
          queries: queries.map((query) => ({
            package: { ecosystem: this.binding.ecosystem, name: query.name },
            version: spell(query.version),
          })),
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
        signal,
      }),
    );

    if (response.status !== 200) {
      throw new Error(
        `${hostOf(this.base)} answered ${String(response.status)} for the advisory query.`,
      );
    }

    const body = await response.json();
    const results =
      isRecord(body) && Array.isArray(body.results) ? (body.results as unknown[]) : undefined;

    if (!results || results.length !== queries.length) {
      throw new Error('The advisory answer could not be read.');
    }

    return results.map(readAnswer);
  }

  /** One record. Rejects for an id that could not be one, a record that is missing or is another's. */
  public advisory(id: string, signal?: AbortSignal): Promise<Advisory> {
    if (!isAdvisoryId(id)) {
      return Promise.reject(new Error(`${String(id).slice(0, 64)} is not a valid advisory id.`));
    }

    let entry = this.advisories.get(id);

    if (!entry) {
      entry = this.limiter
        .run(() => this.http(`${this.base}/v1/vulns/${encodeURIComponent(id)}`, { signal }))
        .then(async (response) => {
          if (response.status === 404) {
            throw new Error(`${id} was not found.`);
          }

          if (response.status !== 200) {
            throw new Error(`${hostOf(this.base)} answered ${String(response.status)} for ${id}.`);
          }

          const advisory = this.binding.parseAdvisory(await response.json(), id);

          if (!advisory) {
            throw new Error(`The record of ${id} could not be read.`);
          }

          return advisory;
        });
      // A failure is not kept, so the next request tries again.
      entry.catch(() => this.advisories.delete(id));
      this.advisories.set(id, entry);
    }

    return raceAbort(entry, signal);
  }

  /** Refresh: every record is asked for again. */
  public expire(): void {
    this.advisories.clear();
  }
}

function readAnswer(result: unknown): OsvAnswer {
  if (!isRecord(result)) {
    return { incomplete: true };
  }

  if (typeof result.next_page_token === 'string' && result.next_page_token) {
    return { incomplete: true };
  }

  if (result.vulns === undefined) {
    return { ids: [] };
  }

  if (!Array.isArray(result.vulns) || result.vulns.length > MAX_IDS) {
    return { incomplete: true };
  }

  const ids: string[] = [];

  for (const entry of result.vulns as unknown[]) {
    const id = isRecord(entry) ? entry.id : undefined;

    if (!isAdvisoryId(id)) {
      return { incomplete: true };
    }

    ids.push(id);
  }

  return { ids };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return toErrorMessage('the advisory service');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
