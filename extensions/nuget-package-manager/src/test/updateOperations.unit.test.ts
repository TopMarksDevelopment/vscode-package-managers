import assert from 'node:assert/strict';

import {
  heldLeftNote,
  needsConfirmation,
  planUpdateOperations,
} from '../extension/packages/updateOperations';
import type { InstalledPackage, PackageInstall } from '../shared/model';

const APP = 'file:///src/App/App.csproj';
const WORKER = 'file:///src/Worker/Worker.csproj';
const TESTS = 'file:///test/Tests/Tests.csproj';

function install(
  projectUri: string,
  id: string,
  overrides: Partial<PackageInstall> = {},
  updateBlockedReason?: string,
): PackageInstall {
  return {
    projectName: projectUri,
    projectUri,
    reference: {
      id,
      version: '3.1.1',
      versionOrigin: 'project',
      ...(updateBlockedReason ? { updateBlockedReason } : {}),
    },
    updateVersion: '4.2.0',
    vulnerabilities: [],
    ...overrides,
  };
}

function withoutUpdate(value: PackageInstall): PackageInstall {
  const { updateVersion: _updateVersion, ...rest } = value;
  return rest;
}

function installed(id: string, installs: PackageInstall[]): InstalledPackage {
  return {
    consolidationNeeded: false,
    deprecated: false,
    id,
    installs,
    lookup: 'found',
    versions: [],
  };
}

const packages = [
  installed('Serilog', [
    install(APP, 'Serilog'),
    install(WORKER, 'Serilog'),
    install(TESTS, 'Serilog', { updateVersion: '4.1.0' }),
  ]),
  installed('Polly', [install(WORKER, 'Polly')]),
];

describe('planUpdateOperations', () => {
  it('updates only the chosen projects, whatever else references the package', () => {
    // The rc1 bug: with one project picked, Update all changed every project.
    assert.deepEqual(
      planUpdateOperations({ ids: ['Serilog'], packages, projectLocations: [APP] }),
      [{ id: 'Serilog', kind: 'install', projectLocations: [APP], version: '4.2.0' }],
    );
  });

  it('groups the chosen projects by the version each moves to', () => {
    assert.deepEqual(
      planUpdateOperations({
        ids: ['Serilog'],
        packages,
        projectLocations: [APP, WORKER, TESTS],
      }),
      [
        { id: 'Serilog', kind: 'install', projectLocations: [APP, WORKER], version: '4.2.0' },
        { id: 'Serilog', kind: 'install', projectLocations: [TESTS], version: '4.1.0' },
      ],
    );
  });

  it('matches package IDs without regard to case, and only the named ones', () => {
    assert.deepEqual(
      planUpdateOperations({ ids: ['polly'], packages, projectLocations: [APP, WORKER] }),
      [{ id: 'Polly', kind: 'install', projectLocations: [WORKER], version: '4.2.0' }],
    );
  });

  it('changes nothing when no chosen project references the package', () => {
    assert.deepEqual(
      planUpdateOperations({ ids: ['Polly'], packages, projectLocations: [APP, TESTS] }),
      [],
    );
    assert.deepEqual(
      planUpdateOperations({ ids: ['Serilog'], packages, projectLocations: [] }),
      [],
    );
  });

  it('leaves out a blocked reference and one with no update', () => {
    const odd = [
      installed('Serilog', [
        install(APP, 'Serilog', {}, 'The version is set by an MSBuild expression.'),
        withoutUpdate(install(WORKER, 'Serilog')),
      ]),
    ];

    assert.deepEqual(
      planUpdateOperations({ ids: ['Serilog'], packages: odd, projectLocations: [APP, WORKER] }),
      [],
    );
  });
});

describe('needsConfirmation', () => {
  const changing = (...changedProjects: string[]) => ({ changedProjects });

  it('writes one operation that changes one project at once', () => {
    const one = planUpdateOperations({ ids: ['Serilog'], packages, projectLocations: [APP] });

    assert.equal(one.length, 1);
    assert.equal(needsConfirmation(one, changing(APP)), false);
    assert.equal(needsConfirmation([], changing()), false);
  });

  it('asks before one operation that changes several projects', () => {
    const one = planUpdateOperations({
      ids: ['Serilog'],
      packages,
      projectLocations: [APP, WORKER],
    });

    assert.equal(one.length, 1);
    assert.equal(needsConfirmation(one, changing(APP, WORKER)), true);
  });

  it('asks before more than one operation, as before', () => {
    const two = planUpdateOperations({
      ids: ['Serilog'],
      packages,
      projectLocations: [APP, WORKER, TESTS],
    });

    assert.equal(two.length, 2);
    assert.equal(needsConfirmation(two, changing(APP)), true);
  });

  it('asks when a shared file changes several projects, though it is the one file written', () => {
    // The plan counts every project reading the written Directory.Packages.props; see
    // packageOperations.unit.test.ts for the planner side.
    const one = planUpdateOperations({ ids: ['Serilog'], packages, projectLocations: [APP] });

    assert.equal(needsConfirmation(one, changing(APP, WORKER, TESTS)), true);
  });
});

describe('heldLeftNote', () => {
  it('names each held project an install left out, and says nothing when none was', () => {
    assert.equal(heldLeftNote('Serilog', []), undefined);
    assert.equal(
      heldLeftNote('Serilog', ['App']),
      'Serilog is held in App, so that project is left as it is.',
    );
    assert.equal(
      heldLeftNote('Serilog', ['App', 'Worker']),
      'Serilog is held in App, Worker, so those projects are left as they are.',
    );
  });

  it('names the first few of many held projects and counts the rest', () => {
    const projects = Array.from({ length: 12 }, (_, index) => `Project${String(index + 1)}`);

    assert.equal(
      heldLeftNote('Serilog', projects),
      'Serilog is held in Project1, Project2, Project3, Project4, Project5 and 7 more, so those projects are left as they are.',
    );
  });
});
