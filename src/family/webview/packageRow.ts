import { namedSentence } from './nameList';
import { formatCount } from '../text';
import { codicon, el } from './dom';
import { formatDownloads, severityLabel } from './format';
import type { Severity } from './format';

export interface RowPublisher {
  readonly name: string;
  /** Explains where the name comes from, for example whether it is an owner or a declared author. */
  readonly title?: string | undefined;
  readonly verified: boolean;
  /** Explains what verification means for this ecosystem. */
  readonly verifiedTitle?: string | undefined;
}

/**
 * What every package row shows, already phrased for display. Managers adapt their own models to this
 * shape, so the rows look and behave identically while the rules behind them stay manager-owned.
 */
export interface PackageRow {
  /** The phrased deprecation notice; its presence marks the package as deprecated. */
  readonly deprecation?: string | undefined;
  readonly description?: string | undefined;
  readonly downloads?: number | undefined;
  /** Shown for search results, where several sources can offer the same ID. */
  readonly feedName?: string | undefined;
  /** Held in every project the row speaks for: left out of bulk updates, said with a badge. */
  readonly held?: boolean | undefined;
  readonly highestSeverity?: Severity | undefined;
  readonly iconUri?: string | undefined;
  readonly id: string;
  readonly issue?: string | undefined;
  readonly key: string;
  /** A neutral remark in the footer, such as that an update needs more than the usual step. */
  readonly note?: string | undefined;
  /** Letters drawn when the package has no icon. */
  readonly placeholder: string;
  /** Projects the package is installed in; empty when it is not installed. */
  readonly projects: readonly string[];
  readonly publisher?: RowPublisher | undefined;
  /** The version an update or consolidation would move to. */
  readonly target?: string | undefined;
  /** Why the installed version could not be checked for vulnerabilities, when it could not. */
  readonly uncheckedReason?: string | undefined;
  /** The installed versions; empty for a search result that is not installed anywhere. */
  readonly versions: readonly string[];
  readonly vulnerabilityCount?: number | undefined;
}

export function packageIcon(dataUri: string | undefined, placeholder: string): HTMLElement {
  return dataUri
    ? el('img', { attributes: { alt: '', src: dataUri }, className: 'package-icon' })
    : el(
        'span',
        { attributes: { 'aria-hidden': 'true' }, className: 'package-icon placeholder' },
        placeholder,
      );
}

/** The tick VS Code shows beside verified publishers, with an accessible name of its own. */
export function verifiedMark(title: string): HTMLElement {
  return el(
    'span',
    {
      attributes: { 'aria-label': 'Verified owner', role: 'img' },
      className: 'verified-mark',
      title,
    },
    codicon('verified-filled'),
  );
}

export function badge(text: string, kind: string): HTMLElement {
  return el('span', { className: `badge ${kind}` }, text);
}

/**
 * One layout for every tab: the name with its warnings and project count, the description, then the
 * publisher beside the installed version and any version it can move to. An action, when present,
 * sits to the right of the first two lines, directly above the version it moves to.
 */
export function renderPackageRow(
  row: PackageRow,
  open: () => void,
  action?: HTMLElement,
  select?: HTMLElement,
): HTMLElement {
  const main = el(
    'button',
    {
      attributes: { type: 'button' },
      className: 'row-main',
      key: row.key,
      onClick: open,
    },
    packageIcon(row.iconUri, row.placeholder),
    el(
      'span',
      { className: 'package-title' },
      el('span', { className: 'package-name', title: row.id }, row.id),
      row.deprecation ? statusMark('circle-slash', 'deprecated', row.deprecation) : undefined,
      row.highestSeverity
        ? vulnerabilityMark(row.highestSeverity, row.vulnerabilityCount ?? 1)
        : undefined,
      row.uncheckedReason ? statusMark('question', 'unchecked', row.uncheckedReason) : undefined,
      row.issue ? statusMark('error', 'issue', row.issue) : undefined,
      row.projects.length > 0 ? projectCount(row.projects) : undefined,
      row.held ? badge('Held', 'held') : undefined,
    ),
    el('span', { className: 'package-description' }, row.description ?? ''),
    el('span', { className: 'package-footer' }, publisherLine(row), versionLine(row)),
  );

  const className = ['package-row', action ? 'with-action' : '', select ? 'selectable' : '']
    .filter(Boolean)
    .join(' ');

  return el('li', { className }, select, main, action);
}

function vulnerabilityMark(severity: Severity, count: number): HTMLElement {
  const label =
    count > 1
      ? `${formatCount(count, 'known vulnerability', 'known vulnerabilities')}, the most severe ${severityLabel(severity).toLowerCase()}`
      : `Known vulnerability, ${severityLabel(severity).toLowerCase()}`;
  return statusMark('bug', `vulnerable ${severity}`, label);
}

/** An icon that carries its meaning in its accessible name and tooltip, not its shape alone. */
function statusMark(icon: string, kind: string, label: string): HTMLElement {
  return el(
    'span',
    {
      attributes: { 'aria-label': label, role: 'img' },
      className: `status-mark ${kind}`,
      title: label,
    },
    codicon(icon),
  );
}

/** The count is all the row shows; its name gives the first few projects, and the details the rest. */
function projectCount(projects: readonly string[]): HTMLElement {
  const label = namedSentence({
    before: `Installed in ${formatCount(projects.length, 'project')}: `,
    names: projects,
  });
  return el(
    'span',
    { attributes: { 'aria-label': label }, className: 'project-count', title: label },
    formatCount(projects.length, 'project'),
  );
}

function publisherLine(row: PackageRow): HTMLElement {
  const publisher = row.publisher;
  const extras = [
    row.downloads === undefined ? undefined : `${formatDownloads(row.downloads)} downloads`,
    row.feedName,
  ].filter((part): part is string => part !== undefined);

  return el(
    'span',
    { className: 'package-publisher', ...(publisher?.title ? { title: publisher.title } : {}) },
    publisher ? el('span', { className: 'publisher-name' }, publisher.name) : undefined,
    publisher?.verified ? verifiedMark(publisher.verifiedTitle ?? 'Verified publisher') : undefined,
    extras.length > 0
      ? el(
          'span',
          { className: 'publisher-extras' },
          `${publisher ? '· ' : ''}${extras.join(' · ')}`,
        )
      : undefined,
    row.note
      ? el('span', { className: 'publisher-extras row-note', title: row.note }, row.note)
      : undefined,
  );
}

function versionLine(row: PackageRow): HTMLElement {
  if (row.versions.length === 0) {
    return el('span', { className: 'package-versions' });
  }

  const current =
    row.versions.length === 1
      ? (row.versions[0] as string)
      : formatCount(row.versions.length, 'version');

  return el(
    'span',
    { className: 'package-versions' },
    el('span', { className: 'version current', title: row.versions.join(', ') }, current),
    row.target ? codicon('arrow-right', 'version-arrow') : undefined,
    row.target
      ? el('span', { className: 'version target', title: `Moves to ${row.target}` }, row.target)
      : undefined,
  );
}
