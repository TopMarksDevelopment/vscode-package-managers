import type { MavenSource } from '../shared/model';
import type { RepositoryHealth } from './repositoryPoms';

export interface SourceInputs {
  /** The refusals since the last Refresh (a 401, a 403, or a 404 without the credential), by key. */
  readonly health: Pick<RepositoryHealth, 'answered'>;
  /** How many workspace POMs declare `<repositories>` or `<pluginRepositories>`. */
  readonly repositoryDeclarations: number;
  /** The rows the user's settings gave, in the order the repositories are asked. */
  readonly settings: readonly MavenSource[];
  /** How many `.mvn/maven.config` files name a settings file. */
  readonly settingsNamed: number;
}

/**
 * The Sources tab: the repositories asked, in Maven's order, each with its last refusal marked;
 * then what a repository supplies and is never used: the repositories its POMs declare, and a
 * settings file its `.mvn/maven.config` names. Ids, hosts and counts only.
 */
export function buildSources(inputs: SourceInputs): MavenSource[] {
  const rows: MavenSource[] = inputs.settings.map((row) => {
    const answered = row.queried ? inputs.health.answered(row.key) : undefined;

    return answered === undefined ? row : { ...row, answered };
  });

  if (inputs.repositoryDeclarations > 0) {
    rows.push({
      key: 'pom-repositories',
      kind: 'pomRepositories',
      location: 'Never asked',
      name: 'Repositories in pom.xml files',
      origin: `Declared by ${inputs.repositoryDeclarations === 1 ? '1 POM' : `${String(inputs.repositoryDeclarations)} POMs`} of this workspace`,
      queried: false,
      reason:
        'A repository a POM declares is never asked, and no credential from your settings is ever sent to one, whatever its id. Maven would send a server’s credential to any repository with that id.',
    });
  }

  if (inputs.settingsNamed > 0) {
    rows.push({
      key: 'named-settings',
      kind: 'settingsFile',
      location: 'Never read',
      name: 'A settings file named in .mvn/maven.config',
      origin: `Named by ${inputs.settingsNamed === 1 ? '1 file' : `${String(inputs.settingsNamed)} files`} of this workspace`,
      queried: false,
      reason:
        'It is the repository’s, not yours, so it is never read: only your own settings say which repositories are asked and where a credential goes.',
    });
  }

  return rows;
}
