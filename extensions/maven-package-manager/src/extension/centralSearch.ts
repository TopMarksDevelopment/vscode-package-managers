import type { HttpClient } from '../../../../src/family/extension/http';
import { isPlainId, isPlainVersion, isSnapshot } from '../shared/coordinates';

/**
 * Browse's search, asked of Maven Central's Solr service. The host is fixed in the code and the only
 * thing sent is the text the user typed into the Browse box, cleaned of everything that is not a
 * word: never a name from a project, a POM or a lock. What comes back is data: it is read for
 * `groupId`, `artifactId` and the newest version, each checked as a plain coordinate, and nothing
 * else of it is kept, shown or followed.
 */
export const SEARCH_HOST = 'search.maven.org';
export const SEARCH_URL = `https://${SEARCH_HOST}/solrsearch/select`;

/**
 * Central caps `rows` at 20 whatever is asked (seen: `rows=100000` came back as 20), so this is the
 * page, and the most that is ever read from an answer.
 */
export const MAX_RESULTS = 20;

/** An answer to 20 results was 11 KB when captured; a megabyte is a body made to be slow. */
export const MAX_SEARCH_CHARACTERS = 1_000_000;

/** Longer than any coordinate, shorter than the webview's own limit on a message. */
export const MAX_QUERY_CHARACTERS = 128;

export interface SearchHit {
  readonly artifactId: string;
  readonly groupId: string;
  readonly id: string;
  /** What the answer calls the newest version, when that is a plain release. */
  readonly latest?: string;
}

export type SearchAnswer =
  | { readonly hits: readonly SearchHit[]; readonly kind: 'found'; readonly total: number }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'failed'; readonly reason: string };

export type SearchRead =
  | {
      readonly hits: readonly SearchHit[];
      readonly ignored: number;
      readonly ok: true;
      readonly total: number;
    }
  | { readonly ok: false; readonly reason: string };

/**
 * Words only. Solr's query syntax (a leading `*` made the service answer in more than 30 seconds
 * when it was captured, and `&`, `#` or `%` would reach the address) has no meaning here, so every
 * character that is not a letter, a digit, a dot, a dash, an underscore or a colon becomes a space.
 */
function words(text: string): string {
  return text.replaceAll(/[^A-Za-z0-9._:-]+/gu, ' ').trim();
}

/** The address of a search, or undefined for text with no word in it or too long to be a name. */
export function centralSearchUrl(text: string): string | undefined {
  if (text.length > MAX_QUERY_CHARACTERS) {
    return undefined;
  }

  const query = words(text);

  return query
    ? `${SEARCH_URL}?q=${encodeURIComponent(query)}&rows=${String(MAX_RESULTS)}&wt=json`
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readHit(doc: unknown): SearchHit | undefined {
  if (!isRecord(doc)) {
    return undefined;
  }

  const { a, g, latestVersion } = doc;

  if (typeof a !== 'string' || typeof g !== 'string' || !isPlainId(a) || !isPlainId(g)) {
    return undefined;
  }

  const latest =
    typeof latestVersion === 'string' && isPlainVersion(latestVersion) && !isSnapshot(latestVersion)
      ? latestVersion
      : undefined;

  return {
    artifactId: a,
    groupId: g,
    id: `${g}:${a}`,
    ...(latest === undefined ? {} : { latest }),
  };
}

/**
 * Reads what Central answered. The id of a result is built here from its group and artifact; the
 * answer's own `id`, its `text` and every other field are ignored. A result that is not plain is
 * left out and counted, and an answer that is not the shape of Solr's is refused whole.
 */
export function readSearch(text: string): SearchRead {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'Maven Central’s search answer could not be read.' };
  }

  if (!isRecord(parsed)) {
    return { ok: false, reason: 'Maven Central’s search answer could not be read.' };
  }

  const header = parsed.responseHeader;

  if (
    parsed.error !== undefined ||
    (isRecord(header) && header.status !== undefined && header.status !== 0)
  ) {
    return { ok: false, reason: 'Maven Central’s search said the search could not be done.' };
  }

  const { response } = parsed;

  if (
    !isRecord(response) ||
    !Array.isArray(response.docs) ||
    typeof response.numFound !== 'number' ||
    !Number.isSafeInteger(response.numFound) ||
    response.numFound < 0
  ) {
    return { ok: false, reason: 'Maven Central’s search answer could not be read.' };
  }

  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  let ignored = 0;

  for (const doc of (response.docs as unknown[]).slice(0, MAX_RESULTS)) {
    const hit = readHit(doc);

    if (!hit) {
      ignored += 1;
    } else if (!seen.has(hit.id)) {
      seen.add(hit.id);
      hits.push(hit);
    }
  }

  return { hits, ignored, ok: true, total: response.numFound };
}

export class CentralSearch {
  public constructor(private readonly http: HttpClient) {}

  /**
   * One GET, never kept: a search is typed, changed and abandoned, and the caller cancels the one
   * before it. A redirect is a failure, and a failure names only the host: the text typed is not
   * repeated in it.
   */
  public async search(text: string, signal?: AbortSignal): Promise<SearchAnswer> {
    if (!words(text)) {
      return { hits: [], kind: 'found', total: 0 };
    }

    const url = centralSearchUrl(text);

    if (url === undefined) {
      return { kind: 'failed', reason: 'That is too long to search for.' };
    }

    if (signal?.aborted) {
      return { kind: 'aborted' };
    }

    try {
      const response = await this.http(url, {
        headers: { accept: 'application/json' },
        redirect: 'manual',
        signal,
      });

      if (response.status !== 200 || !response.text) {
        return {
          kind: 'failed',
          reason: `Maven Central’s search answered ${String(response.status)}.`,
        };
      }

      const body = await response.text();

      if (body.length > MAX_SEARCH_CHARACTERS) {
        return { kind: 'failed', reason: 'Maven Central’s search answer is larger than 1 MB.' };
      }

      const read = readSearch(body);

      return read.ok
        ? { hits: read.hits, kind: 'found', total: read.total }
        : { kind: 'failed', reason: read.reason };
    } catch (error) {
      if (signal?.aborted) {
        return { kind: 'aborted' };
      }

      return {
        kind: 'failed',
        reason: `Maven Central’s search (${SEARCH_HOST}) could not be reached${error instanceof Error && /timed out/u.test(error.message) ? ' in time' : ''}.`,
      };
    }
  }
}
