import assert from 'node:assert/strict';

import { MAX_PROJECTS } from '../../../../src/family/extension/projectCap';
import { summarizeProjects } from '../extension/projects/projectSummaries';
import { MemoryFileSystem } from './support/memoryFileSystem';

/** `count` projects, given in reverse, so a cap that kept the order given would keep the wrong ones. */
function workspace(count: number): { files: MemoryFileSystem; locations: string[] } {
  const files: Record<string, string> = {};

  for (let index = 0; index < count; index += 1) {
    const id = String(index).padStart(4, '0');
    files[`/repo/P${id}/P${id}.csproj`] = '<Project Sdk="Microsoft.NET.Sdk" />';
  }

  return { files: new MemoryFileSystem(files), locations: Object.keys(files).reverse() };
}

describe('the cap on project files', () => {
  it('reads no more than its cap, the first by path, and says so', async () => {
    const { files, locations } = workspace(MAX_PROJECTS + 1);
    const { projects, warnings } = await summarizeProjects(locations, files);

    assert.equal(projects.length, MAX_PROJECTS);
    assert.equal(projects[0]?.relativePath, 'P0000/P0000.csproj');
    assert.equal(
      projects.at(-1)?.relativePath,
      `P${String(MAX_PROJECTS - 1).padStart(4, '0')}/P${String(MAX_PROJECTS - 1).padStart(4, '0')}.csproj`,
    );
    assert.deepEqual(warnings, [
      'The workspace has more than 1000 .csproj, .fsproj and .vbproj files; only the first 1000 are read.',
    ]);
  });

  it('says nothing about the cap when the workspace is within it', async () => {
    const { files, locations } = workspace(MAX_PROJECTS);
    const { projects, warnings } = await summarizeProjects(locations, files);

    assert.equal(projects.length, MAX_PROJECTS);
    assert.deepEqual(warnings, []);
  });
});
