import { ConcurrencyLimiter, raceAbort } from '../../../../src/family/extension/concurrency';
import type { HttpClient, HttpResponse } from '../../../../src/family/extension/http';
import { httpLinkOf } from '../../../../src/family/extension/links';
import { isValidPackageName, normalizeName } from '../shared/names';
import { distributionOf } from './distributions';
import { PYPI_SIMPLE } from './routes';
import { parseSpecifierSet } from './specifiers';
import { compareVersions } from './versions';

/** PyPI's JSON API, which holds what the Simple API does not: a summary, a licence and links. */
const PYPI_JSON = 'https://pypi.org/pypi';

/** PEP 691: the JSON form of a project's page. Nothing else is accepted from PyPI. */
const SIMPLE_JSON = 'application/vnd.pypi.simple.v1+json';

const MAX_PARALLEL_REQUESTS = 10;
/** More files than any project has published; past it the page is cut, and says so. */
export const MAX_FILES = 100_000;
const MAX_TEXT = 300;
const MAX_LINKS = 20;

export class NotFoundError extends Error {
  public constructor(name: string, where = 'on PyPI') {
    super(`${name} was not found ${where}.`);
    this.name = 'NotFoundError';
  }
}

/** One version, from the files an index lists for it. */
export interface IndexVersion {
  /** When its first file was uploaded, as the index wrote it (PEP 700), when it is a date. */
  readonly published?: string;
  /** The `requires-python` of its files, when it is a specifier set this view can read. */
  readonly requiresPython?: string;
  readonly version: string;
  /** The index offers a wheel of it, so nothing has to be built to use it. */
  readonly wheel: boolean;
  /** PEP 592: every file of the version is yanked. */
  readonly yanked: boolean;
  readonly yankedReason?: string;
}

export interface IndexListing {
  /** The page listed more files than are read, so a version may be missing from `versions`. */
  readonly truncated: boolean;
  /** Newest first. */
  readonly versions: readonly IndexVersion[];
}

/** What PyPI's JSON API says of a project. */
export interface ProjectInfo {
  readonly license?: string;
  /** Labelled links, each `http` or `https` and nothing else. */
  readonly links: readonly { readonly label: string; readonly url: string }[];
  readonly summary?: string;
}

export interface PyPiOptions {
  readonly json?: string;
  readonly simple?: string;
}

/**
 * PyPI as this version reads it: a project's page from the Simple API in its JSON form, and a
 * project's summary, licence and links from the JSON API. Nothing is sent but the project's
 * normalised name, and no credential. A name is checked against the PEP 508 rule before it becomes
 * part of an address. An answer is kept until `expire` (Refresh); a failure is not kept.
 */
export class PyPi {
  private readonly infos = new Map<string, Promise<ProjectInfo>>();
  private readonly json: string;
  private readonly limiter = new ConcurrencyLimiter(MAX_PARALLEL_REQUESTS);
  private readonly listings = new Map<string, Promise<IndexListing>>();
  private readonly simple: string;

  public constructor(
    private readonly http: HttpClient,
    options: PyPiOptions = {},
  ) {
    this.simple = (options.simple ?? PYPI_SIMPLE).replace(/\/+$/u, '');
    this.json = (options.json ?? PYPI_JSON).replace(/\/+$/u, '');
  }

  /** Every version the index lists for a project. */
  public versions(name: string, signal?: AbortSignal): Promise<IndexListing> {
    return this.cached(this.listings, name, signal, async (normalized) => {
      const response = await this.get(`${this.simple}/${normalized}/`, name, {
        accept: SIMPLE_JSON,
      });

      return parseSimplePage(await body(response, name), name);
    });
  }

  /** The project's summary, licence and links. */
  public info(name: string, signal?: AbortSignal): Promise<ProjectInfo> {
    return this.cached(this.infos, name, signal, async (normalized) =>
      parseProjectInfo(
        await body(await this.get(`${this.json}/${normalized}/json`, name, {}), name),
      ),
    );
  }

  /** Refresh: every answer is forgotten, so the next lookup asks again. */
  public expire(): void {
    this.listings.clear();
    this.infos.clear();
  }

  private cached<Value>(
    store: Map<string, Promise<Value>>,
    name: string,
    signal: AbortSignal | undefined,
    load: (normalized: string) => Promise<Value>,
  ): Promise<Value> {
    if (!isValidPackageName(name)) {
      return Promise.reject(new Error(`${name.slice(0, 64)} is not a valid package name.`));
    }

    const key = normalizeName(name);
    let entry = store.get(key);

    if (!entry) {
      entry = load(key);
      // A failure is not kept, so the next request tries again.
      entry.catch(() => {
        if (store.get(key) === entry) {
          store.delete(key);
        }
      });
      store.set(key, entry);
    }

    return raceAbort(entry, signal);
  }

  private async get(
    url: string,
    name: string,
    headers: Readonly<Record<string, string>>,
  ): Promise<HttpResponse> {
    const response = await this.limiter.run(() => this.http(url, { headers }));

    if (response.status === 404) {
      throw new NotFoundError(name);
    }

    if (response.status !== 200) {
      throw new Error(`${hostOf(url)} answered ${String(response.status)} for ${name}.`);
    }

    return response;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'The index';
  }
}

async function body(response: HttpResponse, name: string): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    // A body over the size limit says so; anything else is an answer that is not JSON.
    throw error instanceof RangeError
      ? error
      : new Error(`The answer for ${name} could not be read as JSON.`);
  }
}

interface Gathered {
  published?: string;
  requiresPython?: string;
  wheel: boolean;
  yanked: boolean;
  yankedReason?: string;
}

/**
 * Reads a PEP 691 page: its `files`, each with a `filename`, and optionally `requires-python`,
 * `yanked` (true, or the reason as text) and `upload-time`. Everything in it is the index's to
 * write, so each value is checked for its type and cut to a length, and a version is whatever the
 * file's own name says, read by the version reader.
 */
export function parseSimplePage(page: unknown, project: string): IndexListing {
  const files = isRecord(page) && Array.isArray(page.files) ? (page.files as unknown[]) : undefined;

  if (!files) {
    throw new Error(`The answer for ${project.slice(0, 64)} is not a Simple API page.`);
  }

  const versions = new Map<string, Gathered>();

  for (const file of files.slice(0, MAX_FILES)) {
    if (!isRecord(file) || typeof file.filename !== 'string') {
      continue;
    }

    const distribution = distributionOf(file.filename, project);

    if (!distribution) {
      continue;
    }

    const yanked = file.yanked === true || typeof file.yanked === 'string';
    const known = versions.get(distribution.version);
    const requiresPython = readableSpecifier(file['requires-python']);
    const uploaded = dateOf(file['upload-time']);
    const reason =
      typeof file.yanked === 'string' && file.yanked.length > 0
        ? file.yanked.slice(0, MAX_TEXT)
        : undefined;

    if (!known) {
      versions.set(distribution.version, {
        wheel: distribution.wheel,
        yanked,
        ...(uploaded === undefined ? {} : { published: uploaded }),
        ...(requiresPython === undefined ? {} : { requiresPython }),
        ...(reason === undefined ? {} : { yankedReason: reason }),
      });
      continue;
    }

    known.wheel ||= distribution.wheel;
    // A version is yanked only when every file of it is.
    known.yanked &&= yanked;

    if (known.requiresPython === undefined && requiresPython !== undefined) {
      known.requiresPython = requiresPython;
    }

    if (known.yankedReason === undefined && reason !== undefined) {
      known.yankedReason = reason;
    }

    if (uploaded !== undefined && (known.published === undefined || uploaded < known.published)) {
      known.published = uploaded;
    }
  }

  return {
    truncated: files.length > MAX_FILES,
    versions: [...versions.entries()]
      .sort(([left], [right]) => compareVersions(right, left))
      .map(([version, gathered]): IndexVersion => {
        const { yankedReason, ...rest } = gathered;

        return {
          ...rest,
          version,
          ...(gathered.yanked && yankedReason !== undefined ? { yankedReason } : {}),
        };
      }),
  };
}

/** A `requires-python` that is a specifier set, as written; anything else is not kept. */
function readableSpecifier(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_TEXT &&
    parseSpecifierSet(value) !== undefined
    ? value
    : undefined;
}

/** An ISO 8601 time, kept as its text so two can be compared; anything else is not a date. */
function dateOf(value: unknown): string | undefined {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u.test(value)
    ? value
    : undefined;
}

/**
 * Reads the `info` of PyPI's JSON API. A licence can be the whole text of one, so only its first
 * line is kept; a link is kept only if it is `http` or `https` and names no user.
 */
export function parseProjectInfo(document: unknown): ProjectInfo {
  const info = isRecord(document) && isRecord(document.info) ? document.info : undefined;

  if (!info) {
    throw new Error('The answer is not a project of the JSON API.');
  }

  const links: { label: string; url: string }[] = [];
  const add = (label: string, value: unknown): void => {
    const url = typeof value === 'string' ? plainLinkOf(value) : undefined;

    if (url !== undefined && links.length < MAX_LINKS && !links.some((link) => link.url === url)) {
      links.push({ label: label.slice(0, 64), url });
    }
  };

  if (isRecord(info.project_urls)) {
    for (const key of Object.keys(info.project_urls).slice(0, MAX_LINKS)) {
      add(key, info.project_urls[key]);
    }
  }

  add('Homepage', info.home_page);
  add('PyPI', info.package_url);

  const license = firstLine(info.license_expression) ?? firstLine(info.license);
  const summary = firstLine(info.summary);

  return {
    links,
    ...(license === undefined ? {} : { license }),
    ...(summary === undefined ? {} : { summary }),
  };
}

/**
 * An `http` or `https` link with no user name or password in it. One that has either is not drawn:
 * `https://pypi.org@elsewhere.example/` reads as one site and opens another, and a credential in a
 * link is not something to show.
 */
function plainLinkOf(value: string): string | undefined {
  const link = httpLinkOf(value);

  if (link === undefined) {
    return undefined;
  }

  const { password, username } = new URL(link);

  return username === '' && password === '' ? link : undefined;
}

function firstLine(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const line = (value.split(/\r?\n/u, 1)[0] ?? '').trim();

  return line.length === 0 ? undefined : line.slice(0, MAX_TEXT);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
