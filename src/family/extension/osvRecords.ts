import { SEVERITY_ORDER } from '../severity';
import type { Severity } from '../severity';
import { baseScoreOfVector, severityOfScore } from './cvss';
import { httpLinkOf } from './links';

/**
 * One OSV record, as far as it is read. Everything in it is the database's to write: text is shown
 * as text and cut to a length, a link is kept only if it is `http` or `https`, an id is kept only if
 * it could be one, and what is too large to read is marked so, never half read.
 */
export interface Finding {
  /** The other ids the record, or the records of one vulnerability, are known by. */
  readonly aliases: readonly string[];
  readonly cve?: string;
  readonly id: string;
  /** What RustSec calls an advisory that is not a vulnerability (`unmaintained`, `unsound`). */
  readonly informational?: string;
  readonly severity: Severity;
  readonly title: string;
  readonly url?: string;
}

export interface Advisory extends Finding {
  readonly affected: readonly Affected[];
}

interface Affected {
  /** The package's name as the ecosystem compares names (`OsvEcosystem.normaliseName`). */
  readonly name: string;
  readonly ranges: readonly Range[];
  /** Some of it was too large to read, so what is here is not all of it. */
  readonly truncated: boolean;
  readonly versions: ReadonlySet<string>;
}

interface Range {
  readonly events: readonly {
    readonly kind: 'fixed' | 'introduced' | 'lastAffected';
    readonly version: string;
  }[];
  /** A range type this reader does not read (`GIT`), or a version in it that is not one. */
  readonly readable: boolean;
}

/**
 * What differs between the ecosystems OSV records are read for: its name, how names are compared,
 * and how a version is spelled, parsed and ordered. Nothing else about reading a record depends on
 * the ecosystem, so nothing else is asked.
 */
export interface OsvEcosystem {
  /** OSV's name for it (`crates.io`, `Go`); a record's `package.ecosystem` must be exactly this. */
  readonly name: string;
  /** The longest package name read: a record's names are the database's to write. */
  readonly maxNameLength: number;
  /** A package name as the ecosystem compares names. */
  normaliseName(name: string): string;
  /**
   * A version of an event in the form `isVersion` and `compareVersions` read. OSV writes "from the
   * first version" as `0`, which most ecosystems have no spelling for, and an ecosystem's records
   * may leave out something its own versions have (Go's `v`).
   */
  eventVersion(version: string): string;
  isVersion(text: string): boolean;
  /** Negative, zero or positive as the ecosystem orders two versions. */
  compareVersions(left: string, right: string): number;
  /** The spellings a record's `versions` list may use for a version, the version's own included. */
  spellings(version: string): readonly string[];
}

export type Verdict = 'no' | 'unknown' | 'yes';

export interface Assessment {
  readonly affecting: readonly Finding[];
  /** The advisories that could not be checked against the version, which is not clearing it of them. */
  readonly unreadable: readonly string[];
}

export interface OsvRecordReader {
  /** Whether a record covers a version of a package; `unknown` is never read as either answer. */
  affects(advisory: Advisory, name: string, version: string): Verdict;
  /**
   * Re-checks each record against the version rather than trusting that OSV answered only with what
   * applies, then joins the records of one vulnerability (a GitHub advisory and its other
   * database's one name each other as aliases) into one finding: the worst severity, informational
   * if any record says so.
   */
  assess(advisories: readonly Advisory[], name: string, version: string): Assessment;
  /** Undefined for text that is not a record, or is the record of some other id than the one asked for. */
  parseAdvisory(value: unknown, expectedId: string): Advisory | undefined;
}

export const MAX_TITLE = 300;
const MAX_ALIASES = 20;
const MAX_AFFECTED = 50;
const MAX_RANGES = 20;
const MAX_EVENTS = 1000;
const MAX_VERSIONS = 10_000;

/** What an advisory id looks like (`GHSA-xxxx-xxxx-xxxx`, `RUSTSEC-2021-0003`, `GO-2021-0113`, `CVE-2021-25900`). */
const ID = /^[A-Za-z][A-Za-z0-9]{0,15}(?:-[A-Za-z0-9._]{1,40}){1,5}$/u;

export function isAdvisoryId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && ID.test(value);
}

const TEXT_SEVERITIES: Readonly<Record<string, Severity>> = {
  critical: 'critical',
  high: 'high',
  low: 'low',
  medium: 'moderate',
  moderate: 'moderate',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(record: Record<string, unknown> | undefined, key: string): unknown {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

function titleOf(record: Record<string, unknown>): string | undefined {
  const summary = own(record, 'summary');
  const text = typeof summary === 'string' ? summary.trim() : '';

  return text ? text.slice(0, MAX_TITLE) : undefined;
}

/** GitHub's own word for it first, then the base score of a CVSS v3 vector; anything else is unknown. */
function severityOf(record: Record<string, unknown>): Severity {
  const text = own(tableOf(own(record, 'database_specific')), 'severity');

  if (typeof text === 'string' && Object.hasOwn(TEXT_SEVERITIES, text.toLowerCase())) {
    return TEXT_SEVERITIES[text.toLowerCase()] ?? 'unknown';
  }

  const scores = (
    Array.isArray(own(record, 'severity')) ? (own(record, 'severity') as unknown[]) : []
  )
    .slice(0, 8)
    .flatMap((entry) => {
      const vector =
        isRecord(entry) && own(entry, 'type') === 'CVSS_V3' ? own(entry, 'score') : undefined;
      const score = typeof vector === 'string' ? baseScoreOfVector(vector) : undefined;

      return score === undefined ? [] : [score];
    });

  return scores.length > 0 ? severityOfScore(Math.max(...scores)) : 'unknown';
}

function tableOf(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function informationalOf(record: Record<string, unknown>): string | undefined {
  for (const entry of Array.isArray(own(record, 'affected'))
    ? (own(record, 'affected') as unknown[]).slice(0, MAX_AFFECTED)
    : []) {
    const kind = isRecord(entry)
      ? own(tableOf(own(entry, 'database_specific')), 'informational')
      : undefined;

    if (typeof kind === 'string' && /^[a-z][a-z-]{0,31}$/u.test(kind)) {
      return kind;
    }
  }

  return undefined;
}

/** The advisory's own page when there is one, else the first link of any kind: only `http` and `https`. */
function linkOf(references: unknown): string | undefined {
  const entries = (Array.isArray(references) ? references : []).slice(0, 50).filter(isRecord);
  const find = (wanted?: string): string | undefined =>
    entries
      .filter((entry) => wanted === undefined || own(entry, 'type') === wanted)
      .map((entry) => httpLinkOf(own(entry, 'url')))
      .find((link) => link !== undefined);

  return find('ADVISORY') ?? find('WEB') ?? find();
}

const EVENT_KINDS = [
  ['introduced', 'introduced'],
  ['fixed', 'fixed'],
  ['last_affected', 'lastAffected'],
] as const;

/** The record to name a vulnerability by: GitHub's, which carries a severity, then by id. */
function compareForPrimary(left: Advisory, right: Advisory): number {
  const rank = (advisory: Advisory): number => (advisory.id.startsWith('GHSA-') ? 0 : 1);

  return rank(left) - rank(right) || left.id.localeCompare(right.id);
}

function merge(primary: Advisory, members: readonly Advisory[]): Finding {
  const ids = new Set(members.flatMap((member) => [member.id, ...member.aliases]));
  ids.delete(primary.id);

  const severity =
    SEVERITY_ORDER.find((candidate) => members.some((member) => member.severity === candidate)) ??
    'unknown';
  const informational = members.find((member) => member.informational)?.informational;
  const url = primary.url ?? members.find((member) => member.url)?.url;
  const cve = primary.cve ?? members.find((member) => member.cve)?.cve;

  return {
    aliases: [...ids].sort(),
    id: primary.id,
    severity,
    title: primary.title,
    ...(cve === undefined ? {} : { cve }),
    ...(informational === undefined ? {} : { informational }),
    ...(url === undefined ? {} : { url }),
  };
}

/** Joins the records that name each other as aliases, which are one vulnerability, into groups. */
function groupByAlias(advisories: readonly Advisory[]): Map<string, Advisory[]> {
  const group = new Map<string, string>();
  const find = (id: string): string => {
    let root = group.get(id) ?? id;

    while ((group.get(root) ?? root) !== root) {
      root = group.get(root) ?? root;
    }

    group.set(id, root);
    return root;
  };

  for (const advisory of advisories) {
    for (const other of advisory.aliases) {
      group.set(find(other), find(advisory.id));
    }
  }

  const groups = new Map<string, Advisory[]>();

  for (const advisory of advisories) {
    const root = find(advisory.id);
    const members = groups.get(root);

    if (members) {
      members.push(advisory);
    } else {
      groups.set(root, [advisory]);
    }
  }

  return groups;
}

/** The reader of one ecosystem's OSV records. The rules are the same for every ecosystem. */
export function createOsvRecordReader(ecosystem: OsvEcosystem): OsvRecordReader {
  function readAffected(entry: unknown): Affected[] {
    if (!isRecord(entry)) {
      return [];
    }

    const pack = tableOf(own(entry, 'package'));
    const name = own(pack, 'name');

    if (
      own(pack, 'ecosystem') !== ecosystem.name ||
      typeof name !== 'string' ||
      name.length > ecosystem.maxNameLength
    ) {
      return [];
    }

    const rangeList = Array.isArray(own(entry, 'ranges'))
      ? (own(entry, 'ranges') as unknown[])
      : [];
    const versionList = Array.isArray(own(entry, 'versions'))
      ? (own(entry, 'versions') as unknown[])
      : [];

    return [
      {
        name: ecosystem.normaliseName(name),
        ranges: rangeList.slice(0, MAX_RANGES).map(readRange),
        truncated: rangeList.length > MAX_RANGES || versionList.length > MAX_VERSIONS,
        versions: new Set(
          versionList
            .slice(0, MAX_VERSIONS)
            .filter((version): version is string => typeof version === 'string'),
        ),
      },
    ];
  }

  function readRange(value: unknown): Range {
    const events: Range['events'][number][] = [];
    const list =
      isRecord(value) && Array.isArray(own(value, 'events'))
        ? (own(value, 'events') as unknown[])
        : [];
    let readable =
      isRecord(value) &&
      (own(value, 'type') === 'SEMVER' || own(value, 'type') === 'ECOSYSTEM') &&
      list.length <= MAX_EVENTS;

    for (const event of list.slice(0, MAX_EVENTS)) {
      for (const [key, kind] of EVENT_KINDS) {
        const version = isRecord(event) ? own(event, key) : undefined;

        if (typeof version === 'string') {
          const text = ecosystem.eventVersion(version);

          if (ecosystem.isVersion(text)) {
            events.push({ kind, version: text });
          } else {
            readable = false;
          }
        }
      }
    }

    return { events, readable };
  }

  /** OSV's order of events: sorted by version, then each switches the state, as the specification says. */
  function inRange(range: Range, version: string): boolean {
    let affected = false;

    for (const event of [...range.events].sort((left, right) =>
      ecosystem.compareVersions(left.version, right.version),
    )) {
      if (event.kind === 'introduced') {
        affected ||= ecosystem.compareVersions(version, event.version) >= 0;
      } else if (event.kind === 'fixed') {
        affected &&= ecosystem.compareVersions(version, event.version) < 0;
      } else {
        affected &&= ecosystem.compareVersions(version, event.version) <= 0;
      }
    }

    return affected;
  }

  function affects(advisory: Advisory, packageName: string, version: string): Verdict {
    if (!ecosystem.isVersion(version)) {
      return 'unknown';
    }

    const name = ecosystem.normaliseName(packageName);
    let named = false;
    let unclear = false;

    for (const entry of advisory.affected) {
      if (entry.name !== name) {
        continue;
      }

      named = true;

      if (ecosystem.spellings(version).some((spelling) => entry.versions.has(spelling))) {
        return 'yes';
      }

      unclear ||= entry.truncated;

      for (const range of entry.ranges) {
        if (!range.readable) {
          unclear = true;
        } else if (inRange(range, version)) {
          return 'yes';
        }
      }
    }

    return named && !unclear ? 'no' : 'unknown';
  }

  function assess(
    advisories: readonly Advisory[],
    packageName: string,
    version: string,
  ): Assessment {
    const affecting: Finding[] = [];
    const unreadable: string[] = [];

    for (const members of groupByAlias(advisories).values()) {
      const verdicts = members.map((member) => affects(member, packageName, version));
      const primary = [...members].sort(compareForPrimary)[0] as Advisory;

      if (verdicts.includes('yes')) {
        affecting.push(merge(primary, members));
      } else if (verdicts.includes('unknown')) {
        unreadable.push(primary.id);
      }
    }

    return {
      affecting: affecting.sort(
        (left, right) =>
          SEVERITY_ORDER.indexOf(left.severity) - SEVERITY_ORDER.indexOf(right.severity) ||
          left.id.localeCompare(right.id),
      ),
      unreadable: unreadable.sort(),
    };
  }

  function parseAdvisory(value: unknown, expectedId: string): Advisory | undefined {
    if (!isRecord(value) || own(value, 'id') !== expectedId || !isAdvisoryId(expectedId)) {
      return undefined;
    }

    const aliases = (
      Array.isArray(own(value, 'aliases')) ? (own(value, 'aliases') as unknown[]) : []
    )
      .filter(isAdvisoryId)
      .slice(0, MAX_ALIASES);
    const affected = (
      Array.isArray(own(value, 'affected')) ? (own(value, 'affected') as unknown[]) : []
    )
      .slice(0, MAX_AFFECTED)
      .flatMap(readAffected);
    const informational = informationalOf(value);
    const url = linkOf(own(value, 'references'));
    const cve = [expectedId, ...aliases].find((id) => id.startsWith('CVE-'));

    return {
      affected,
      aliases,
      id: expectedId,
      severity: severityOf(value),
      title: titleOf(value) ?? expectedId,
      ...(cve === undefined ? {} : { cve }),
      ...(informational === undefined ? {} : { informational }),
      ...(url === undefined ? {} : { url }),
    };
  }

  return { affects, assess, parseAdvisory };
}
