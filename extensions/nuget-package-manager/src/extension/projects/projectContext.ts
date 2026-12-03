import { toErrorMessage } from '../../../../../src/family/extension/sourcePlace';
import type { LoadedMsbuildFile, ProjectContext } from './packageResolution';
import { parseMsbuildDocument } from './projectParser';

/**
 * The file operations project discovery and package edits need. Locations are opaque strings
 * (URIs in the extension host) so the logic stays independent of VS Code.
 */
export interface ProjectFileSystem {
  displayPath(location: string): string;
  hasUnsavedChanges(location: string): boolean;
  join(directory: string, name: string): string;
  /** The containing directory, or undefined at a filesystem root. */
  parentDirectory(location: string): string | undefined;
  /** The file's text, or undefined when it does not exist. */
  readText(location: string): Promise<string | undefined>;
  /** Starts the writes of one change, which `restore` puts back together if it fails. */
  startWrites(): ProjectWrites;
  /**
   * Why the file may not be written, or undefined: it is a symbolic link (a repository can commit a
   * project file as a link to a file outside the workspace), its folder is outside every workspace
   * folder once links are followed, or an editor holds unsaved changes to it.
   */
  writeRefusal(location: string): Promise<string | undefined>;
}

export interface ProjectWrites {
  /** Writes a whole file in the encoding it had, keeping it first so `restore` can put it back. */
  write(location: string, text: string): Promise<void>;
  /** Puts back every file written, the last first; throws naming any it could not. */
  restore(): Promise<void>;
}

const MAX_CENTRAL_IMPORT_DEPTH = 8;

/**
 * Loads MSBuild files once per discovery so projects sharing `Directory.*.props` files do not
 * re-read or re-parse them.
 */
export class MsbuildFileLoader {
  private readonly directorySearches = new Map<string, Promise<LoadedMsbuildFile | undefined>>();
  private readonly files = new Map<string, Promise<LoadedMsbuildFile | undefined>>();

  public constructor(private readonly fileSystem: ProjectFileSystem) {}

  public async loadProjectContext(projectLocation: string): Promise<ProjectContext> {
    const project = await this.load(projectLocation);

    if (!project) {
      throw new Error(`${this.fileSystem.displayPath(projectLocation)} no longer exists.`);
    }

    const projectDirectory = this.fileSystem.parentDirectory(projectLocation);
    const directoryBuildProps = projectDirectory
      ? await this.findAbove(projectDirectory, 'Directory.Build.props')
      : undefined;
    const centralPackageFiles: LoadedMsbuildFile[] = [];
    let central = projectDirectory
      ? await this.findAbove(projectDirectory, 'Directory.Packages.props')
      : undefined;

    while (central && centralPackageFiles.length < MAX_CENTRAL_IMPORT_DEPTH) {
      centralPackageFiles.push(central);

      if (!central.document.importsParentPackagesProps) {
        break;
      }

      const centralDirectory = this.fileSystem.parentDirectory(central.location);
      const parentDirectory = centralDirectory
        ? this.fileSystem.parentDirectory(centralDirectory)
        : undefined;
      central = parentDirectory
        ? await this.findAbove(parentDirectory, 'Directory.Packages.props')
        : undefined;
    }

    return {
      centralPackageFiles,
      project,
      ...(directoryBuildProps ? { directoryBuildProps } : {}),
    };
  }

  private findAbove(directory: string, fileName: string): Promise<LoadedMsbuildFile | undefined> {
    const key = `${directory}\n${fileName}`;
    let search = this.directorySearches.get(key);

    if (!search) {
      search = this.findAboveUncached(directory, fileName);
      this.directorySearches.set(key, search);
    }

    return search;
  }

  private async findAboveUncached(
    directory: string,
    fileName: string,
  ): Promise<LoadedMsbuildFile | undefined> {
    const file = await this.load(this.fileSystem.join(directory, fileName));

    if (file) {
      return file;
    }

    const parent = this.fileSystem.parentDirectory(directory);
    return parent ? this.findAbove(parent, fileName) : undefined;
  }

  private load(location: string): Promise<LoadedMsbuildFile | undefined> {
    let file = this.files.get(location);

    if (!file) {
      file = this.loadUncached(location);
      this.files.set(location, file);
    }

    return file;
  }

  private async loadUncached(location: string): Promise<LoadedMsbuildFile | undefined> {
    const text = await this.fileSystem.readText(location);

    if (text === undefined) {
      return undefined;
    }

    const displayPath = this.fileSystem.displayPath(location);

    try {
      return { displayPath, document: parseMsbuildDocument(text), location, text };
    } catch (error) {
      throw new Error(`Could not read ${displayPath}: ${toErrorMessage(error)}`, { cause: error });
    }
  }
}
