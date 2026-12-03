import type { ProjectSummary } from '../shared/model';
import type { Environment, ParsedNpmrc } from './npmrc';
import type { RegistryConfig } from './npmrc';
import { buildRegistryConfig, parseNpmrc } from './npmrc';
import type { WorkspaceFiles } from './projects';

export interface RegistryConfigSources {
  /** Read only by the user's own `.npmrc`; see `parseNpmrc`. */
  readonly environment: Environment;
  /** Workspace `.npmrc` files can carry credentials and redirect requests, so they need trust. */
  readonly trusted: boolean;
  /** Where the user-level `.npmrc` is, when the platform has one. */
  readonly userConfig: string | undefined;
}

export interface LoadedRegistryConfig {
  readonly config: RegistryConfig;
  /** What to call each `.npmrc` that declared something, by location. */
  readonly labels: ReadonlyMap<string, string>;
  /** The workspace `.npmrc` that registries are added to and removed from. */
  readonly target?: string;
  readonly warnings: readonly string[];
}

const USER_CONFIG_LABEL = 'Your user .npmrc';

/**
 * The registries and credentials npm would use for the discovered projects. Each project's
 * settings are the user-level \`.npmrc\` overridden by every \`.npmrc\` from the workspace folder down
 * to the project. One view talks to one set of registries, so when projects disagree the first one
 * wins and the others are named in a warning.
 */
export async function loadRegistryConfig(
  files: WorkspaceFiles,
  projects: readonly ProjectSummary[],
  sources: RegistryConfigSources,
): Promise<LoadedRegistryConfig> {
  const warnings = new Set<string>();
  const parsedFiles = new Map<string, Promise<ParsedNpmrc | undefined>>();
  const parse = (location: string): Promise<ParsedNpmrc | undefined> => {
    let entry = parsedFiles.get(location);

    if (!entry) {
      // A workspace's `.npmrc` does not get the user's environment: it would choose which variable
      // goes to which host.
      const environment = location === sources.userConfig ? sources.environment : undefined;

      entry = files
        .readText(location)
        .then((text) =>
          text === undefined ? undefined : { ...parseNpmrc(text, environment), origin: location },
        );
      parsedFiles.set(location, entry);
    }

    return entry;
  };

  const labels = new Map<string, string>();
  const user = sources.userConfig ? await parse(sources.userConfig) : undefined;

  if (sources.userConfig && user) {
    labels.set(sources.userConfig, '~/.npmrc');
  }

  const configs: { readonly config: RegistryConfig; readonly project: ProjectSummary }[] = [];
  let ignoredWorkspaceFile = false;

  for (const project of projects) {
    // Nearest first from the file system walk, so reverse it: the project overrides its parents.
    const directories = files.directoriesToRoot(project.uri).reverse();
    const layers: ParsedNpmrc[] = user ? [prefixProblems(user, USER_CONFIG_LABEL)] : [];

    for (const directory of directories) {
      const location = files.join(directory, '.npmrc');

      if (!sources.trusted) {
        ignoredWorkspaceFile ||= await files.exists(location);
        continue;
      }

      const parsed = await parse(location);

      if (parsed) {
        labels.set(location, files.displayPath(location));
        layers.push(prefixProblems(parsed, files.displayPath(location)));
      }
    }

    const built = buildRegistryConfig(layers);
    built.problems.forEach((problem) => warnings.add(problem));
    configs.push({ config: built.config, project });

    if (project.manager === 'yarn' && (await hasYarnConfig(files, directories))) {
      warnings.add(
        `${project.name} has a .yarnrc.yml. Registries it names are not read yet; only .npmrc settings apply.`,
      );
    }
  }

  const built = configs[0]?.config ?? buildRegistryConfig(user ? [user] : []).config;
  // Before trust, the user's own registries are asked as a stranger would ask them.
  const chosen = sources.trusted ? built : built.withholding();
  const disagreeing = configs.filter(({ config }) => config.routing !== chosen.routing);

  if (disagreeing.length > 0) {
    warnings.add(
      `Projects use different registries. Package information comes from the registries of ${configs[0]?.project.name ?? 'the first project'}; ${disagreeing.map(({ project }) => project.name).join(', ')} differ.`,
    );
  }

  for (const host of chosen.insecureCredentialHosts()) {
    warnings.add(`Credentials for ${host} are not sent because it is not served over HTTPS.`);
  }

  if (chosen.withholdsAny) {
    warnings.add(
      'The credentials in your user .npmrc are not sent until you trust the workspace. A package of a registry that needs one shows that it needs trust to be looked up.',
    );
  }

  if (ignoredWorkspaceFile) {
    warnings.add(
      'This workspace has a .npmrc that is ignored until you trust the workspace. Packages come from the registries in your user .npmrc, or the public npm registry.',
    );
  }

  const folder = configs[0]
    ? files.directoriesToRoot(configs[0].project.uri).at(-1)
    : files.workspaceFolders()[0];

  return {
    config: chosen,
    labels,
    warnings: [...warnings],
    ...(folder ? { target: files.join(folder, '.npmrc') } : {}),
  };
}

function prefixProblems(parsed: ParsedNpmrc, label: string): ParsedNpmrc {
  return {
    ...parsed,
    problems: parsed.problems.map((problem) => `${label}: ${problem}`),
  };
}

async function hasYarnConfig(
  files: WorkspaceFiles,
  directories: readonly string[],
): Promise<boolean> {
  for (const directory of directories) {
    if (await files.exists(files.join(directory, '.yarnrc.yml'))) {
      return true;
    }
  }

  return false;
}
