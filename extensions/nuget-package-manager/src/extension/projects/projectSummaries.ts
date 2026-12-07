import { capProjects } from '../../../../../src/family/extension/projectCap';
import { toErrorMessage } from '../../../../../src/family/extension/sourcePlace';
import type { ProjectSummary } from '../../shared/model';
import type { ProjectFileSystem } from './projectContext';
import { MsbuildFileLoader } from './projectContext';
import { resolveProjectPackages, toFileReference } from './packageResolution';

export interface ProjectDiscoveryResult {
  readonly projects: readonly ProjectSummary[];
  readonly warnings: readonly string[];
}

export async function summarizeProjects(
  locations: readonly string[],
  fileSystem: ProjectFileSystem,
): Promise<ProjectDiscoveryResult> {
  const loader = new MsbuildFileLoader(fileSystem);
  const warnings: string[] = [];
  // Sorted before the cap, as the list is, so the projects read are the first ones listed.
  const capped = capProjects(
    [...locations].sort((left, right) =>
      fileSystem.displayPath(left).localeCompare(fileSystem.displayPath(right)),
    ),
    '.csproj, .fsproj and .vbproj files',
  );
  const projects = await Promise.all(
    capped.read.map(async (location): Promise<ProjectSummary | undefined> => {
      try {
        const context = await loader.loadProjectContext(location);
        const resolved = resolveProjectPackages(context);
        const centralFile = context.centralPackageFiles[0];

        return {
          name: projectName(location),
          packages: resolved.references,
          relativePath: context.project.displayPath,
          uri: location,
          ...(resolved.centralPackageManagement && centralFile
            ? { centralPackagesFile: toFileReference(centralFile) }
            : {}),
        };
      } catch (error) {
        const message = toErrorMessage(error, 'Unknown project parsing error.');
        const displayPath = fileSystem.displayPath(location);
        warnings.push(
          message.startsWith('Could not read')
            ? message
            : `Could not read ${displayPath}: ${message}`,
        );
        return undefined;
      }
    }),
  );

  return {
    projects: projects
      .filter((project): project is ProjectSummary => project !== undefined)
      .sort((left, right) => left.relativePath.localeCompare(right.relativePath)),
    warnings: [...(capped.warning ? [capped.warning] : []), ...[...new Set(warnings)].sort()],
  };
}

function projectName(location: string): string {
  const fileName = decodeURIComponent(
    location
      .replace(/[?#].*$/u, '')
      .split('/')
      .at(-1) ?? location,
  );
  const extensionIndex = fileName.lastIndexOf('.');
  return extensionIndex > 0 ? fileName.slice(0, extensionIndex) : fileName;
}
