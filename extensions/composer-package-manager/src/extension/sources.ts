import type { ProjectSummary, RepositorySource } from '../shared/model';
import { isValidRepositoryId, REPOSITORY_TYPES } from '../shared/names';
import { Credentials, NO_AUTH, parseAuth } from './credentials';
import type { AuthData } from './credentials';
import {
  composeRepositories,
  queryability,
  switchesOffPackagist,
  usesPackagist,
} from './repositories';
import type { RepositoryDirective, RepositorySlot } from './repositories';
import type { WorkspaceFiles } from './projects';
import { parseJson } from './userConfiguration';
import type { UserConfiguration } from './userConfiguration';

/** Where one project's packages are looked up, and with what. All of it stays in the host. */
export interface ProjectSources {
  readonly credentials: Credentials;
  /** Repositories the workspace declares that are not applied, because it is not trusted. */
  readonly ignored: number;
  readonly slots: readonly RepositorySlot[];
}

export interface ComposedSources {
  readonly byProject: ReadonlyMap<string, ProjectSources>;
  /** The projects, with Packagist marked off where the composed repositories leave it out. */
  readonly projects: readonly ProjectSummary[];
  readonly rows: readonly RepositorySource[];
  readonly warnings: readonly string[];
}

export interface SourcesInput {
  readonly declarations: ReadonlyMap<string, readonly RepositoryDirective[]>;
  readonly files: WorkspaceFiles;
  readonly projects: readonly ProjectSummary[];
  readonly trusted: boolean;
  readonly user: UserConfiguration;
}

/** Said of an `http` repository on this machine, which lookups ask and Composer does not; see the design. */
export const INSECURE_LOCAL_REASON =
  'Lookups ask it over http, but Composer refuses http, even to this machine, unless config.secure-http is false.';

/** Said of a user's repository whose credential is held back before trust. */
export const WITHHELD_REASON =
  'A credential is set for its host, and is not sent until this workspace is trusted.';

/**
 * Works out, for each project, the repositories its lookups go through and the credentials they
 * carry, and the rows the Sources tab shows. Composer applies the global `auth.json`, then the
 * project's, then `COMPOSER_AUTH`. In an untrusted workspace the project's repositories and
 * `auth.json` are ignored, because a workspace could otherwise send lookups, and the credentials
 * the user holds, wherever it likes; only a project's switching Packagist off is kept, since that
 * can only mean fewer requests. The user's own credentials, from the global `auth.json` and
 * `COMPOSER_AUTH`, are withheld too until then: the user's repositories are asked as a stranger.
 */
export async function composeSources(input: SourcesInput): Promise<ComposedSources> {
  const { declarations, files, projects, trusted, user } = input;
  const warnings = [...user.warnings];
  const byProject = new Map<string, ProjectSources>();
  const rows: RepositorySource[] = [];
  const workspaceHoldsOwn: string[] = [];
  // Before trust the user's own credentials are known but not sent: the family's rule.
  const asStranger = (credentials: Credentials): Credentials =>
    trusted ? credentials : credentials.withheld();
  const globalCredentials = asStranger(Credentials.from(user.globalAuth, user.environmentAuth));

  for (const project of projects) {
    const declared = declarations.get(project.uri) ?? [];
    const authText = await files.readText(files.join(files.join(project.uri, '..'), 'auth.json'));
    const authUsed = trusted ? await readProjectAuth(authText, project, warnings, files) : NO_AUTH;
    const applied = trusted ? declared : declared.filter(switchesOffPackagist);
    const ignored = trusted ? 0 : declared.filter((directive) => directive.kind === 'add').length;
    const slots = composeRepositories([
      { directives: user.repositories, origin: 'global' },
      { directives: applied, origin: 'project' },
    ]);
    const credentials = asStranger(
      Credentials.from(user.globalAuth, authUsed, user.environmentAuth),
    );

    if (!trusted && (ignored > 0 || authText !== undefined)) {
      workspaceHoldsOwn.push(project.name);
    }

    byProject.set(project.uri, { credentials, ignored, slots });
    rows.push(...projectRows(project, declared, credentials, trusted));
  }

  if (workspaceHoldsOwn.length > 0) {
    warnings.push(
      `This workspace is not trusted, so the repositories and auth.json it declares (${workspaceHoldsOwn.join(', ')}) are ignored. Lookups use Packagist and your own Composer configuration only.`,
    );
  }

  rows.push(
    ...directiveRows(user.repositories, 'global', undefined, globalCredentials, 'global', true),
  );

  const switchedOff = projects.filter((project) => {
    const slots = byProject.get(project.uri)?.slots;
    return slots !== undefined && !usesPackagist(slots);
  });

  rows.push({
    enabled: projects.length === 0 || switchedOff.length < projects.length,
    hasCredential: false,
    key: 'packagist',
    queried: true,
    scope: 'default',
    type: 'composer',
    ...(switchedOff.length > 0
      ? { reason: `Switched off in ${switchedOff.map((project) => project.name).join(', ')}.` }
      : {}),
  });

  return {
    byProject,
    projects: projects.map((project) => {
      const slots = byProject.get(project.uri)?.slots;
      return slots === undefined || usesPackagist(slots) === !project.packagistDisabled
        ? project
        : { ...project, packagistDisabled: !usesPackagist(slots) };
    }),
    rows,
    warnings,
  };
}

/** A project's `auth.json`; one that is not JSON is ignored, and the warning does not quote it. */
async function readProjectAuth(
  text: string | undefined,
  project: ProjectSummary,
  warnings: string[],
  files: WorkspaceFiles,
): Promise<AuthData> {
  if (text === undefined) {
    return NO_AUTH;
  }

  const value = parseJson(text);

  if (value === undefined) {
    warnings.push(
      `${files.displayPath(files.join(files.join(project.uri, '..'), 'auth.json'))} is not valid JSON, so it is ignored.`,
    );
    return NO_AUTH;
  }

  return parseAuth(value);
}

function projectRows(
  project: ProjectSummary,
  declared: readonly RepositoryDirective[],
  credentials: Credentials,
  trusted: boolean,
): RepositorySource[] {
  return directiveRows(
    declared,
    'project',
    { name: project.name, uri: project.uri },
    credentials,
    project.uri,
    trusted,
  );
}

function directiveRows(
  directives: readonly RepositoryDirective[],
  scope: 'global' | 'project',
  project: { readonly name: string; readonly uri: string } | undefined,
  credentials: Credentials,
  keyPrefix: string,
  applied: boolean,
): RepositorySource[] {
  return directives.flatMap((directive, position): RepositorySource[] => {
    if (directive.kind !== 'add') {
      return [];
    }

    const { repository } = directive;
    const asking = queryability(repository);
    const options = optionsText(repository);

    return [
      {
        hasCredential: applied && asking.ok && credentials.has(asking.url),
        key: `${keyPrefix}#${String(position)}`,
        queried: applied && asking.ok,
        scope,
        type: repository.type,
        ...(applied ? {} : { ignored: true }),
        ...(repository.id === undefined ? {} : { id: repository.id }),
        ...(options ? { options } : {}),
        ...(repository.place ? { place: repository.place } : {}),
        ...(project ? { project } : {}),
        ...removal(scope, repository),
        ...(!applied
          ? { reason: 'Ignored until this workspace is trusted.' }
          : asking.ok
            ? reasonOf([
                ...(asking.url.startsWith('http:') ? [INSECURE_LOCAL_REASON] : []),
                ...(credentials.withholds(asking.url) ? [WITHHELD_REASON] : []),
              ])
            : { reason: `Not queried: ${asking.reason}.` }),
      },
    ];
  });
}

function reasonOf(reasons: readonly string[]): { reason?: string } {
  return reasons.length > 0 ? { reason: reasons.join(' ') } : {};
}

const REMOVABLE_TYPES: ReadonlySet<string> = new Set(REPOSITORY_TYPES);

/** Which rows can be removed is the design's Sources section; a reason quotes no id, type or address. */
function removal(
  scope: 'global' | 'project',
  repository: { readonly id?: string | undefined; readonly type: string },
): { removeBlockedReason?: string } {
  const reason =
    scope === 'global'
      ? 'This view does not edit the global config.json.'
      : repository.id === undefined
        ? 'It is declared without an id, so Composer cannot name it to remove it. Edit composer.json.'
        : !REMOVABLE_TYPES.has(repository.type)
          ? 'Only a composer, vcs or path repository is removed here. Edit composer.json.'
          : isValidRepositoryId(repository.id)
            ? undefined
            : 'Its id is not one this view passes to Composer. Edit composer.json.';

  return reason === undefined ? {} : { removeBlockedReason: reason };
}

/** Package names in `only` and `exclude` are not secrets; the address never appears here. */
function optionsText(repository: {
  readonly canonical: boolean;
  readonly exclude?: readonly string[] | undefined;
  readonly only?: readonly string[] | undefined;
}): string | undefined {
  const parts = [
    ...(repository.only ? [`only ${repository.only.join(', ')}`] : []),
    ...(repository.exclude ? [`exclude ${repository.exclude.join(', ')}`] : []),
    ...(repository.canonical ? [] : ['not canonical']),
  ];

  return parts.length > 0 ? parts.join('; ') : undefined;
}
