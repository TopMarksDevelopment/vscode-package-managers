import assert from 'node:assert/strict';

import {
  heldLeftNote,
  planUpdateOperations,
  updateNeedsConfirmation,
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

describe('updateNeedsConfirmation', () => {
  it('asks before more than one operation, and writes a single one at once', () => {
    // Today's rule, kept as it is; whether one operation across projects should ask is open.
    const one = planUpdateOperations({
      ids: ['Serilog'],
      packages,
      projectLocations: [APP, WORKER],
    });
    const two = planUpdateOperations({
      ids: ['Serilog'],
      packages,
      projectLocations: [APP, WORKER, TESTS],
    });

    assert.equal(one.length, 1);
    assert.equal(updateNeedsConfirmation(one), false);
    assert.equal(two.length, 2);
    assert.equal(updateNeedsConfirmation(two), true);
    assert.equal(updateNeedsConfirmation([]), false);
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
});
