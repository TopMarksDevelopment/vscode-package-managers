import type { WorkspaceFiles } from './files';

/**
 * The `-D` lines of `.mvn/maven.config`, which Maven applies as user properties: they win over a
 * POM's property of the same name, in the project, in a remote parent and inside an imported BOM
 * (all seen in Maven 3.9.11, with the effective POM kept in `test/fixtures/maven`). Each line is one
 * argument (seen), so `-Da=1 -Db=2` on one line sets `a` to `1 -Db=2`; the last of a repeated name
 * wins; a name with no `=` is `true`; the value is everything after the first `=`.
 *
 * This is data in a file the repository commits, and nothing here runs: no other argument is read
 * (`-s` names a settings file and `-P` a profile, and neither is followed), no program is started,
 * and the file is read only if it is inside the workspace and not a link. The owner decided this
 * on 2026-11-19, in the session that built phase 2.
 */

/** A `.mvn/maven.config` is a few lines; far more than any is refused whole. */
export const MAX_CONFIG_CHARACTERS = 64 * 1024;
const MAX_PROPERTIES = 500;
/** As long as an expansion may be, which is what the value would be cut to anyway. */
const MAX_VALUE = 1_000;
/** How many folders up a POM is looked from; a workspace is not deeper than this. */
const MAX_LEVELS = 64;

const NAME = /^[A-Za-z0-9_.-]{1,200}$/u;
/** Names the model fills itself, and the environment, which is never read (design decision 8). */
const NOT_PROPERTIES = /^(?:env|pom|project)\./u;

export interface CommandLineProperty {
  /** 1-based, in the file. */
  readonly line: number;
  readonly value: string;
}

export interface CommandLine {
  /** The file the properties are from; also what a model built with them is cached by. */
  readonly location: string;
  /** How many arguments were left unread because they are not a property this view uses. */
  readonly other: number;
  /**
   * It names a settings file (`-s`, `-gs`, `--settings`), which is the repository's and is never
   * read: Maven would send that file's credentials, and to the addresses it chooses.
   */
  readonly namesSettings?: true;
  readonly problem?: string;
  readonly properties: ReadonlyMap<string, CommandLineProperty>;
}

export function readMavenConfig(text: string, location: string): CommandLine {
  if (text.length > MAX_CONFIG_CHARACTERS) {
    return {
      location,
      other: 0,
      problem: 'It is larger than 64 KB, which is more than is read, so it is not read.',
      properties: new Map(),
    };
  }

  const properties = new Map<string, CommandLineProperty>();
  let other = 0;
  let namesSettings = false;

  text.split(/\r?\n/u).forEach((raw, index) => {
    const line = raw.trim();

    if (line === '' || line.startsWith('#')) {
      return;
    }

    if (!line.startsWith('-D')) {
      namesSettings ||= /^(?:-g?s|--(?:global-)?settings)(?:$|[\s=]|(?<=^-g?s)\S)/u.test(line);
      other += 1;
      return;
    }

    const equals = line.indexOf('=');
    const name = (equals === -1 ? line.slice(2) : line.slice(2, equals)).trim();
    const value = equals === -1 ? 'true' : line.slice(equals + 1);

    if (
      !NAME.test(name) ||
      NOT_PROPERTIES.test(name) ||
      value.length > MAX_VALUE ||
      (!properties.has(name) && properties.size >= MAX_PROPERTIES)
    ) {
      other += 1;
      return;
    }

    properties.set(name, { line: index + 1, value });
  });

  return { location, other, properties, ...(namesSettings ? { namesSettings: true } : {}) };
}

/**
 * The `.mvn/maven.config` that applies to a POM: the nearest above it, as Maven finds the folder
 * that holds `.mvn`, and never one outside the workspace or that is a link. Each file is read once.
 * A nearer `.mvn` folder without a `maven.config` is not seen, so a farther file is used then.
 */
export class MavenConfigs {
  private readonly read = new Map<string, Promise<CommandLine | undefined>>();

  public constructor(private readonly files: WorkspaceFiles) {}

  public async of(pomLocation: string): Promise<CommandLine | undefined> {
    for (let level = 0; level < MAX_LEVELS; level++) {
      const candidate = this.files.join(pomLocation, `${'../'.repeat(level)}.mvn/maven.config`);

      if (!(await this.files.isReadable(candidate))) {
        // Outside the workspace, or a link: nothing farther is read either.
        return undefined;
      }

      const found = await this.file(candidate);

      if (found) {
        return found;
      }
    }

    return undefined;
  }

  private file(location: string): Promise<CommandLine | undefined> {
    let kept = this.read.get(location);

    if (!kept) {
      kept = this.files
        .readText(location, MAX_CONFIG_CHARACTERS)
        .then((text) => (text === undefined ? undefined : readMavenConfig(text, location)));
      this.read.set(location, kept);
    }

    return kept;
  }
}
