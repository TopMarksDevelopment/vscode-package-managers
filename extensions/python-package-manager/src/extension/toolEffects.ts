import type { ProjectSummary, Tool } from '../shared/model';
import type { PlannedStep } from './changePlan';
import { CREDENTIAL_SETTINGS } from './ownSettings';
import type { KeyringChoice } from './userConfig';

/**
 * What each tool does when it is run for a change, said before it is: the environment boundary in
 * the words a user decides by. The last sentence of Poetry's is the one thing no option stops.
 */
export const TOOL_EFFECTS: Readonly<Record<Tool, string>> = {
  poetry:
    'Poetry resolves the project again and rewrites pyproject.toml and poetry.lock, and nothing else: it is run so that it creates no virtual environment, installs nothing and asks no keyring. To read the metadata of a dependency that has no wheel, Poetry builds it, which runs that package’s own build code; no option stops that.',
  uv: 'uv resolves the project again and rewrites pyproject.toml and uv.lock, and nothing else: it is run so that it creates no virtual environment, installs nothing, builds no package (so runs no build code), downloads no Python and starts no keyring program.',
};

/**
 * The same with the user's own `useKeyring` setting on and a keyring of their own choosing in
 * force: the sentence about the keyring is no longer true, so it is not said.
 */
export const TOOL_EFFECTS_WITH_KEYRING: Readonly<Record<Tool, string>> = {
  poetry:
    'Poetry resolves the project again and rewrites pyproject.toml and poetry.lock, and nothing else: it is run so that it creates no virtual environment and installs nothing. It may ask your keyring for a credential, because your own useKeyring setting is on; a keyring setting in the project’s own files is not used. To read the metadata of a dependency that has no wheel, Poetry builds it, which runs that package’s own build code; no option stops that.',
  uv: 'uv resolves the project again and rewrites pyproject.toml and uv.lock, and nothing else: it is run so that it creates no virtual environment, installs nothing, builds no package (so runs no build code) and downloads no Python. It may start the keyring program on your PATH for a credential, because your own useKeyring setting is on and your own uv configuration asks for it; a keyring setting in the project’s own files is not used.',
};

/** What a tool does when it is run, given the keyring it is run with. */
export function toolEffects(tool: Tool, keyring: KeyringChoice): string {
  const uses = tool === 'uv' ? keyring.uv === 'subprocess' : keyring.poetry;

  return (uses ? TOOL_EFFECTS_WITH_KEYRING : TOOL_EFFECTS)[tool];
}

/**
 * Said on a Poetry project, before a change to it and in the log as it runs, when its own files
 * give a name an address on a host the user has not listed. Poetry would send the password, and
 * show the client certificate, the user keeps for that name to that address, so it is run without
 * them; a source that is the user's own then fails until its host is listed.
 */
export function withheldPasswords(names: readonly string[]): string {
  const these = names.length === 1 ? 'that name an address' : 'those names addresses';

  return `Poetry is run without the password you keep for ${names.join(', ')} (in Poetry’s auth.toml, its keyring or POETRY_HTTP_BASIC_<NAME>_PASSWORD), or the client certificate (in Poetry’s config.toml or POETRY_CERTIFICATES_<NAME>_CLIENT_CERT), because the project’s pyproject.toml or poetry.toml gives ${these} on a host not in ${CREDENTIAL_SETTINGS.trustedHosts}. If the source is yours, add its host to that setting; until then, a change that needs either fails.`;
}

/**
 * Said on a uv project, before a change to it and in the log as it runs, when its own files give an
 * index name an address on a host the user has not listed. uv would send the user name and password
 * `UV_INDEX_<NAME>_USERNAME` and `_PASSWORD` hold to that address (seen with uv 0.11.32), so it is
 * run without them; an index that is the user's own then fails until its host is listed.
 */
export function withheldUvCredentials(names: readonly string[]): string {
  const these = names.length === 1 ? 'that name an address' : 'those names addresses';

  return `uv is run without the user name and password you keep for ${names.join(', ')} (in UV_INDEX_<NAME>_USERNAME and UV_INDEX_<NAME>_PASSWORD), because the project’s pyproject.toml or uv.toml gives ${these} on a host not in ${CREDENTIAL_SETTINGS.trustedHosts}. If the index is yours, add its host to that setting; until then, a change that needs them fails.`;
}

/** What a tool is run without for the names a project gives unlisted hosts. */
export function withheldCredentials(tool: Tool, names: readonly string[]): string {
  return tool === 'uv' ? withheldUvCredentials(names) : withheldPasswords(names);
}

/**
 * What the tools of a plan do when they run, for the question asked before they do: each tool's
 * effects, then for each project the credentials its tool is run without, from the projects as last
 * read.
 */
export function planEffects(
  steps: readonly Pick<PlannedStep, 'project' | 'tool'>[],
  projects: readonly ProjectSummary[],
  keyring: KeyringChoice,
): string {
  const withheld = steps.flatMap((step) => {
    const names =
      projects.find((project) => project.uri === step.project.uri)?.sourcesOutsideTrustedHosts ??
      [];

    return names.length > 0
      ? [`${step.project.name}: ${withheldCredentials(step.tool, names)}`]
      : [];
  });

  return [
    ...[...new Set(steps.map((step) => step.tool))]
      .sort()
      .map((tool) => toolEffects(tool, keyring)),
    ...new Set(withheld),
  ].join(' ');
}
