import assert from 'node:assert/strict';

import {
  OperationConflictError,
  PackageOperationService,
} from '../extension/packages/packageOperationService';
import type {
  OperationOutcome,
  OperationRequest,
} from '../extension/packages/packageOperationService';
import type { OperationPlan, PackageOperation } from '../extension/packages/packageOperations';
import { MemoryFileSystem } from './support/memoryFileSystem';

const PROJECT = '/repo/App/App.csproj';
const CENTRAL_PROJECT = '/repo/central/Central/Central.csproj';
const CENTRAL_PROPS = '/repo/central/Directory.Packages.props';
const PROJECT_TEXT = `<Project Sdk="Microsoft.NET.Sdk">
  <ItemGroup>
    <PackageReference Include="Serilog" Version="4.0.0" />
  </ItemGroup>
</Project>
`;
const CENTRAL_PROJECT_TEXT = `<Project Sdk="Microsoft.NET.Sdk">
  <ItemGroup>
    <PackageReference Include="Serilog" />
  </ItemGroup>
</Project>
`;
const CENTRAL_PROPS_TEXT = `<Project>
  <PropertyGroup>
    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
  </PropertyGroup>
  <ItemGroup>
    <PackageVersion Include="Serilog" Version="4.0.0" />
  </ItemGroup>
</Project>
`;

function install(id: string, version: string, projectLocation = PROJECT): PackageOperation {
  return { id, kind: 'install', projectLocations: [projectLocation], version };
}

describe('PackageOperationService', () => {
  let fileSystem: MemoryFileSystem;
  let service: PackageOperationService;
  const accept = (): Promise<boolean> => Promise.resolve(true);

  beforeEach(() => {
    fileSystem = new MemoryFileSystem({
      [CENTRAL_PROJECT]: CENTRAL_PROJECT_TEXT,
      [CENTRAL_PROPS]: CENTRAL_PROPS_TEXT,
      [PROJECT]: PROJECT_TEXT,
    });
    service = new PackageOperationService(fileSystem);
  });

  it('serializes concurrent operations so neither change is lost', async () => {
    const outcomes = await Promise.all([
      service.execute({
        confirm: accept,
        knownProjects: [],
        operations: [install('Dapper', '2.1.35')],
      }),
      service.execute({
        confirm: accept,
        knownProjects: [],
        operations: [install('Polly', '8.5.0')],
      }),
      service.execute({
        confirm: accept,
        knownProjects: [],
        operations: [install('Serilog', '4.2.0')],
      }),
    ]);

    assert.deepEqual(
      outcomes.map((outcome) => outcome.status),
      ['applied', 'applied', 'applied'],
    );
    assert.equal(
      fileSystem.text(PROJECT),
      `<Project Sdk="Microsoft.NET.Sdk">
  <ItemGroup>
    <PackageReference Include="Dapper" Version="2.1.35" />
    <PackageReference Include="Polly" Version="8.5.0" />
    <PackageReference Include="Serilog" Version="4.2.0" />
  </ItemGroup>
</Project>
`,
    );
  });

  it('refuses to edit a file that has unsaved editor changes', async () => {
    fileSystem.dirty.add(PROJECT);

    await assert.rejects(
      service.execute({
        confirm: accept,
        knownProjects: [],
        operations: [install('Dapper', '2.1.35')],
      }),
      (error: unknown) =>
        error instanceof OperationConflictError && /unsaved changes/u.test(error.message),
    );
    assert.deepEqual(fileSystem.writes, []);
  });

  it('detects a file that changed while confirmation was pending', async () => {
    const confirm = (): Promise<boolean> => {
      fileSystem.files.set(PROJECT, PROJECT_TEXT.replace('4.0.0', '4.1.0'));
      return Promise.resolve(true);
    };

    await assert.rejects(
      service.execute({ confirm, knownProjects: [], operations: [install('Serilog', '4.2.0')] }),
      (error: unknown) =>
        error instanceof OperationConflictError && /changed while/u.test(error.message),
    );
    assert.deepEqual(fileSystem.writes, []);
  });

  it('writes nothing through a project file that is a symbolic link', async () => {
    fileSystem.links.add(PROJECT);
    let asked = false;

    await assert.rejects(
      service.execute({
        confirm: () => {
          asked = true;
          return Promise.resolve(true);
        },
        knownProjects: [],
        operations: [install('Dapper', '2.1.35')],
      }),
      /App\.csproj is a symbolic link, so nothing is written to it/u,
    );
    assert.equal(asked, false);
    assert.deepEqual(fileSystem.writesThroughLinks, []);
    assert.deepEqual(fileSystem.writes, []);
  });

  it('writes none of the files of a change when one of them is a link', async () => {
    fileSystem.links.add(CENTRAL_PROPS);

    await assert.rejects(
      service.execute({
        confirm: accept,
        knownProjects: [],
        operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      }),
      /Directory\.Packages\.props is a symbolic link/u,
    );
    assert.deepEqual(fileSystem.writesThroughLinks, []);
    assert.deepEqual(fileSystem.writes, []);
    assert.equal(fileSystem.text(CENTRAL_PROJECT), CENTRAL_PROJECT_TEXT);
  });

  it('writes nothing when a file became a link while confirmation was pending', async () => {
    const confirm = (): Promise<boolean> => {
      fileSystem.links.add(CENTRAL_PROPS);
      return Promise.resolve(true);
    };

    await assert.rejects(
      service.execute({
        confirm,
        knownProjects: [],
        operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      }),
      /symbolic link/u,
    );
    assert.deepEqual(fileSystem.writesThroughLinks, []);
    assert.deepEqual(fileSystem.writes, []);
  });

  it('writes none of the files of a change when one is in a folder outside the workspace', async () => {
    fileSystem.outside.add(CENTRAL_PROPS);
    let asked = false;

    await assert.rejects(
      service.execute({
        confirm: () => {
          asked = true;
          return Promise.resolve(true);
        },
        knownProjects: [],
        operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      }),
      /Directory\.Packages\.props is not inside a workspace folder once links are followed/u,
    );
    assert.equal(asked, false);
    assert.deepEqual(fileSystem.writes, []);
  });

  it('writes nothing when a file’s folder became a link out of the workspace while confirmation was pending', async () => {
    await assert.rejects(
      service.execute({
        confirm: () => {
          fileSystem.outside.add(CENTRAL_PROPS);
          return Promise.resolve(true);
        },
        knownProjects: [],
        operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      }),
      /not inside a workspace folder/u,
    );
    assert.deepEqual(fileSystem.writes, []);
  });

  it('names the files it could not put back when restoring fails too', async () => {
    fileSystem.failingWrites.add(CENTRAL_PROPS);
    fileSystem.failingRestores.add(CENTRAL_PROJECT);

    await assert.rejects(
      service.execute({
        confirm: accept,
        knownProjects: [],
        operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      }),
      (error: unknown) =>
        error instanceof Error &&
        /need manual review: Central\.csproj could not be put back/u.test(error.message) &&
        !/already changed were restored/u.test(error.message),
    );
  });

  it('restores files already written when a later write fails', async () => {
    fileSystem.failingWrites.add(CENTRAL_PROPS);
    let plan: OperationPlan | undefined;

    await assert.rejects(
      service.execute({
        confirm: (candidate) => {
          plan = candidate;
          return Promise.resolve(true);
        },
        knownProjects: [],
        operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      }),
      /Files already changed were restored/u,
    );

    assert.deepEqual(
      plan?.changes.map((change) => change.location),
      [CENTRAL_PROJECT, CENTRAL_PROPS],
    );
    assert.equal(fileSystem.text(CENTRAL_PROJECT), CENTRAL_PROJECT_TEXT);
    assert.equal(fileSystem.text(CENTRAL_PROPS), CENTRAL_PROPS_TEXT);
  });

  it('restores the file whose own write failed part of the way, and not only the ones before it', async () => {
    fileSystem.partialWrites.add(CENTRAL_PROPS);

    await assert.rejects(
      service.execute({
        confirm: () => Promise.resolve(true),
        knownProjects: [],
        operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      }),
      /Files already changed were restored/u,
    );

    assert.equal(fileSystem.text(CENTRAL_PROJECT), CENTRAL_PROJECT_TEXT);
    assert.equal(fileSystem.text(CENTRAL_PROPS), CENTRAL_PROPS_TEXT);
  });

  it('puts back the first file too when its own write is the one that fails, and claims no earlier file', async () => {
    fileSystem.partialWrites.add(CENTRAL_PROJECT);

    await assert.rejects(
      service.execute({
        confirm: () => Promise.resolve(true),
        knownProjects: [],
        operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      }),
      (error: unknown) =>
        error instanceof Error &&
        /Simulated partial write/u.test(error.message) &&
        !/already changed were restored|need manual review/u.test(error.message),
    );

    assert.equal(fileSystem.text(CENTRAL_PROJECT), CENTRAL_PROJECT_TEXT);
    assert.equal(fileSystem.text(CENTRAL_PROPS), CENTRAL_PROPS_TEXT);
  });

  it('writes nothing when the change is cancelled or already in place', async () => {
    let confirmations = 0;
    const cancel = (): Promise<boolean> => {
      confirmations += 1;
      return Promise.resolve(false);
    };

    const cancelled = await service.execute({
      confirm: cancel,
      knownProjects: [],
      operations: [install('Serilog', '4.2.0')],
    });
    const unchanged = await service.execute({
      confirm: cancel,
      knownProjects: [],
      operations: [install('Serilog', '4.0.0')],
    });

    assert.equal(cancelled.status, 'cancelled');
    assert.equal(unchanged.status, 'nothingToDo');
    assert.equal(confirmations, 1);
    assert.deepEqual(fileSystem.writes, []);
  });

  it('keeps processing queued operations after one fails', async () => {
    fileSystem.dirty.add(CENTRAL_PROJECT);

    const [failed, succeeded] = await Promise.allSettled([
      service.execute({
        confirm: accept,
        knownProjects: [],
        operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      }),
      service.execute({
        confirm: accept,
        knownProjects: [],
        operations: [install('Dapper', '2.1.35')],
      }),
    ]);

    assert.equal(failed.status, 'rejected');
    assert.equal(succeeded.status, 'fulfilled');
    assert.match(fileSystem.text(PROJECT), /Include="Dapper" Version="2\.1\.35"/u);
  });
});

describe('PackageOperationService cancelling', () => {
  const projects = ['/repo/A/A.csproj', '/repo/B/B.csproj', '/repo/C/C.csproj'];
  let fileSystem: MemoryFileSystem;
  let service: PackageOperationService;

  /** Three projects that share nothing, so the update is three steps. */
  const updateAll = (whileWriting?: OperationRequest['whileWriting']): Promise<OperationOutcome> =>
    service.execute({
      confirm: () => Promise.resolve(true),
      knownProjects: [],
      operations: projects.map((location) => install('Serilog', '4.2.0', location)),
      ...(whileWriting ? { whileWriting } : {}),
    });

  /** Presses Cancel as the write to `location` begins, which the step under way then finishes. */
  function cancelWhenWriting(location: string, files = fileSystem): () => boolean {
    let pressed = false;
    const write = files.writeText.bind(files);
    files.writeText = (target, text) => {
      pressed ||= target === location;
      return write(target, text);
    };

    return () => pressed;
  }

  beforeEach(() => {
    fileSystem = new MemoryFileSystem(
      Object.fromEntries(projects.map((location) => [location, PROJECT_TEXT])),
    );
    service = new PackageOperationService(fileSystem);
  });

  it('runs one of three steps when cancelled after the first, skips two and reports two', async () => {
    const cancelled = cancelWhenWriting(projects[0] ?? '');

    const outcome = await updateAll((_steps, write) => write(cancelled));

    assert.equal(outcome.status === 'applied' ? outcome.notRun : undefined, 2);
    assert.deepEqual(fileSystem.writes, [projects[0]]);
    assert.match(fileSystem.text(projects[0] ?? ''), /Version="4\.2\.0"/u);
    assert.equal(fileSystem.text(projects[1] ?? ''), PROJECT_TEXT);
    assert.equal(fileSystem.text(projects[2] ?? ''), PROJECT_TEXT);
  });

  it('finishes the step under way and reports none left when cancelled during the last', async () => {
    const cancelled = cancelWhenWriting(projects[2] ?? '');

    const outcome = await updateAll((_steps, write) => write(cancelled));

    assert.equal(outcome.status === 'applied' ? outcome.notRun : undefined, 0);
    assert.deepEqual(fileSystem.writes, projects);
  });

  it('changes nothing about an update that is not cancelled', async () => {
    const asked: number[] = [];

    const outcome = await updateAll((steps, write) => {
      asked.push(steps);
      return write(() => false);
    });
    const unobserved = await service.execute({
      confirm: () => Promise.resolve(true),
      knownProjects: [],
      operations: [install('Serilog', '4.3.0', projects[0])],
    });

    assert.equal(outcome.status === 'applied' ? outcome.notRun : undefined, 0);
    assert.equal(unobserved.status === 'applied' ? unobserved.notRun : undefined, 0);
    assert.deepEqual(fileSystem.writes.slice(0, 3), projects);
    assert.deepEqual(asked, [3]);
  });

  it('tells the caller how many steps there are, so a single one is not offered a Cancel', async () => {
    const asked: number[] = [];
    const centrally = new MemoryFileSystem({
      [CENTRAL_PROJECT]: CENTRAL_PROJECT_TEXT,
      [CENTRAL_PROPS]: CENTRAL_PROPS_TEXT,
    });

    await new PackageOperationService(centrally).execute({
      confirm: () => Promise.resolve(true),
      knownProjects: [],
      operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      whileWriting: (steps, write) => {
        asked.push(steps);
        return write(() => false);
      },
    });

    assert.deepEqual(asked, [1]);
    assert.deepEqual(centrally.writes, [CENTRAL_PROJECT, CENTRAL_PROPS]);
  });

  it('never splits the files of one step, so cancelling cannot leave a reference with no version', async () => {
    const centrally = new MemoryFileSystem({
      [CENTRAL_PROJECT]: CENTRAL_PROJECT_TEXT,
      [CENTRAL_PROPS]: CENTRAL_PROPS_TEXT,
    });

    // Cancel is pressed as the project is written, before its Directory.Packages.props is.
    const cancelled = cancelWhenWriting(CENTRAL_PROJECT, centrally);
    const outcome = await new PackageOperationService(centrally).execute({
      confirm: () => Promise.resolve(true),
      knownProjects: [],
      operations: [install('Dapper', '2.1.35', CENTRAL_PROJECT)],
      whileWriting: (_steps, write) => write(cancelled),
    });

    assert.equal(outcome.status === 'applied' ? outcome.notRun : undefined, 0);
    assert.deepEqual(centrally.writes, [CENTRAL_PROJECT, CENTRAL_PROPS]);
  });

  it('still restores every file written when a later step fails', async () => {
    fileSystem.failingWrites.add(projects[2] ?? '');

    await assert.rejects(updateAll(), /Files already changed were restored/u);

    for (const location of projects) {
      assert.equal(fileSystem.text(location), PROJECT_TEXT);
    }
  });

  it('does not ask for Cancel before the plan is confirmed', async () => {
    let offered = 0;

    const outcome = await service.execute({
      confirm: () => Promise.resolve(false),
      knownProjects: [],
      operations: projects.map((location) => install('Serilog', '4.2.0', location)),
      whileWriting: (_steps, write) => {
        offered += 1;
        return write(() => false);
      },
    });

    assert.equal(outcome.status, 'cancelled');
    assert.equal(offered, 0);
  });
});
