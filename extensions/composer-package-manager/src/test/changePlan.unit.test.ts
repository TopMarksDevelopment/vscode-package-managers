import assert from 'node:assert/strict';

import {
  allowDependencyMoves,
  planConsolidate,
  planInstall,
  planUninstall,
  planUpdate,
} from '../extension/changePlan';
import type { PlannedStep } from '../extension/changePlan';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { PackageLookup } from '../extension/lookups';
import type { ProjectSummary } from '../shared/model';
import { dependency, locked, projectOf } from './support/projects';
import { storeHolding } from '../../../../src/family/test/support/holdStorage';

const found = (...versions: string[]): PackageLookup => ({
  releases: versions.map((version) => ({ keywords: [], license: [], requirements: [], version })),
  status: 'found',
});

function packagesFor(
  projects: readonly ProjectSummary[],
  lookups: Record<string, PackageLookup> = {},
  includePrerelease = false,
): ReturnType<typeof buildInstalledPackages> {
  return buildInstalledPackages(projects, new Map(Object.entries(lookups)), includePrerelease);
}

const changes = (steps: readonly PlannedStep[]): unknown[] =>
  steps.map((step) => [step.project.name, step.change]);

describe('planInstall', () => {
  it('requires the chosen version in each chosen project, in the section it is declared in', () => {
    const projects = [
      projectOf('app', [locked('psr/log', '3.0.2')]),
      projectOf('lib', [locked('psr/log', '3.0.2', { kind: 'development' })]),
    ];

    const plan = planInstall({
      id: 'psr/log',
      packages: packagesFor(projects),
      projects,
      projectUris: projects.map((project) => project.uri),
      version: '3.0.0',
    });

    assert.deepEqual(changes(plan.steps), [
      [
        'app',
        { kind: 'runtime', name: 'psr/log', noUpdate: false, type: 'require', version: '3.0.0' },
      ],
      [
        'lib',
        {
          kind: 'development',
          name: 'psr/log',
          noUpdate: false,
          type: 'require',
          version: '3.0.0',
        },
      ],
    ]);
    assert.deepEqual(plan.skipped, []);
  });

  it('adds a package that is not there yet to require, and to the manifest only when there is no lock', () => {
    const projects = [projectOf('app', []), projectOf('lib', [], { hasLock: false })];

    const plan = planInstall({
      id: 'psr/log',
      packages: packagesFor(projects),
      projects,
      projectUris: projects.map((project) => project.uri),
      version: 'v3.0.2',
    });

    assert.deepEqual(changes(plan.steps), [
      [
        'app',
        { kind: 'runtime', name: 'psr/log', noUpdate: false, type: 'require', version: 'v3.0.2' },
      ],
      [
        'lib',
        { kind: 'runtime', name: 'psr/log', noUpdate: true, type: 'require', version: 'v3.0.2' },
      ],
    ]);
  });

  it('puts a package no project declares yet in the section asked for, and leaves one that does to say', () => {
    const projects = [projectOf('app', []), projectOf('lib', [locked('psr/log', '3.0.2')])];

    const plan = planInstall({
      id: 'psr/log',
      kind: 'development',
      packages: packagesFor(projects),
      projects,
      projectUris: projects.map((project) => project.uri),
      version: '3.0.2',
    });

    assert.deepEqual(changes(plan.steps), [
      [
        'app',
        {
          kind: 'development',
          name: 'psr/log',
          noUpdate: false,
          type: 'require',
          version: '3.0.2',
        },
      ],
    ]);
    assert.deepEqual(plan.skipped, [
      {
        name: 'psr/log',
        project: 'lib',
        reason:
          'It is already declared in lib, so it is not moved to another section here. Remove it first.',
      },
    ]);
  });

  it('expects the lock to say the chosen version, or the manifest to say the constraint it wrote', () => {
    const projects = [
      projectOf('app', [locked('psr/log', '3.0.1')]),
      projectOf('lib', [], { hasLock: false }),
    ];

    const plan = planInstall({
      id: 'psr/log',
      packages: packagesFor(projects),
      projects,
      projectUris: projects.map((project) => project.uri),
      version: '3.0.2',
    });

    assert.deepEqual(plan.steps[0]?.expectations, [
      { before: '3.0.1', constraint: '^3.0.2', name: 'psr/log', version: '3.0.2' },
    ]);
    assert.deepEqual(plan.steps[1]?.expectations, [
      { constraint: '^3.0.2', name: 'psr/log', version: '3.0.2' },
    ]);
  });

  it('works only on projects it discovered, ignoring any other location', () => {
    const projects = [projectOf('app', []), projectOf('lib', [])];

    const plan = planInstall({
      id: 'psr/log',
      packages: [],
      projects,
      projectUris: ['file:///elsewhere/composer.json', projects[1]?.uri ?? '', 'file:///app/../x'],
      version: '3.0.2',
    });

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['lib'],
    );
  });

  it('plans nothing at all when no location is one it knows', () => {
    const plan = planInstall({
      id: 'psr/log',
      packages: [],
      projects: [projectOf('app', [])],
      projectUris: ['file:///elsewhere/composer.json'],
      version: '3.0.2',
    });

    assert.deepEqual(plan, { skipped: [], steps: [] });
  });

  it('leaves out a project that declares the package in both sections, and says why', () => {
    const projects = [
      projectOf('app', [
        locked('psr/log', '3.0.2', { changeBlockedReason: 'Declared twice.' }),
        locked('psr/log', '3.0.2', { changeBlockedReason: 'Declared twice.', kind: 'development' }),
      ]),
      projectOf('lib', []),
    ];

    const plan = planInstall({
      id: 'psr/log',
      packages: packagesFor(projects),
      projects,
      projectUris: projects.map((project) => project.uri),
      version: '3.0.0',
    });

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['lib'],
    );
    assert.deepEqual(plan.skipped, [
      { name: 'psr/log', project: 'app', reason: 'Declared twice.' },
    ]);
  });

  describe('when the version chosen is the update the host offered', () => {
    const lookups = { 'psr/log': found('3.0.2', '3.5.0', '4.0.0') };

    it('moves the lock alone when the constraint allows it, instead of rewriting the constraint', () => {
      const projects = [projectOf('app', [locked('psr/log', '3.0.2', { constraint: '^3.0' })])];

      const plan = planInstall({
        id: 'psr/log',
        packages: packagesFor(projects, { 'psr/log': found('3.0.2', '3.5.0') }),
        projects,
        projectUris: [projects[0]?.uri ?? ''],
        version: '3.5.0',
      });

      assert.deepEqual(changes(plan.steps), [['app', { names: ['psr/log'], type: 'update' }]]);
      assert.deepEqual(plan.steps[0]?.expectations, [
        { before: '3.0.2', name: 'psr/log', version: '3.5.0' },
      ]);
    });

    it('requires it when the constraint excludes it', () => {
      const projects = [projectOf('app', [locked('psr/log', '3.0.2', { constraint: '^3.0' })])];

      const plan = planInstall({
        id: 'psr/log',
        packages: packagesFor(projects, lookups),
        projects,
        projectUris: [projects[0]?.uri ?? ''],
        version: 'v4.0.0',
      });

      assert.deepEqual(changes(plan.steps), [
        [
          'app',
          { kind: 'runtime', name: 'psr/log', noUpdate: false, type: 'require', version: '4.0.0' },
        ],
      ]);
    });

    it('requires any other version, including an older one, as the version picker says', () => {
      const projects = [projectOf('app', [locked('psr/log', '3.0.2', { constraint: '^3.0' })])];

      const plan = planInstall({
        id: 'psr/log',
        packages: packagesFor(projects, lookups),
        projects,
        projectUris: [projects[0]?.uri ?? ''],
        version: '3.1.0',
      });

      assert.deepEqual(changes(plan.steps), [
        [
          'app',
          { kind: 'runtime', name: 'psr/log', noUpdate: false, type: 'require', version: '3.1.0' },
        ],
      ]);
    });
  });
});

describe('planUninstall', () => {
  it('removes the package from the section that declares it, in each project that does', () => {
    const projects = [
      projectOf('app', [locked('psr/log', '3.0.2')]),
      projectOf('lib', [locked('psr/log', '3.0.2', { kind: 'development' })], { hasLock: false }),
      projectOf('other', [locked('monolog/monolog', '3.0.0')]),
    ];

    const plan = planUninstall({
      id: 'psr/log',
      projects,
      projectUris: projects.map((project) => project.uri),
    });

    assert.deepEqual(changes(plan.steps), [
      ['app', { kind: 'runtime', name: 'psr/log', noUpdate: false, type: 'remove' }],
      ['lib', { kind: 'development', name: 'psr/log', noUpdate: true, type: 'remove' }],
    ]);
    assert.deepEqual(plan.steps[0]?.expectations, [{ name: 'psr/log', removed: true }]);
  });

  it('ignores locations it does not know, and plans nothing for a project without the package', () => {
    const projects = [projectOf('app', [locked('psr/log', '3.0.2')]), projectOf('lib', [])];

    assert.deepEqual(
      planUninstall({ id: 'psr/log', projects, projectUris: ['file:///elsewhere/composer.json'] }),
      { skipped: [], steps: [] },
    );
    assert.deepEqual(
      planUninstall({ id: 'psr/log', projects, projectUris: [projects[1]?.uri ?? ''] }),
      { skipped: [], steps: [] },
    );
  });

  it('leaves out a package declared in both sections, and says why', () => {
    const projects = [
      projectOf('app', [
        dependency('psr/log', { changeBlockedReason: 'Declared twice.' }),
        dependency('psr/log', { changeBlockedReason: 'Declared twice.', kind: 'development' }),
      ]),
    ];

    const plan = planUninstall({ id: 'psr/log', projects, projectUris: [projects[0]?.uri ?? ''] });

    assert.deepEqual(plan.steps, []);
    assert.deepEqual(plan.skipped, [
      { name: 'psr/log', project: 'app', reason: 'Declared twice.' },
    ]);
  });
});

describe('planUpdate', () => {
  const lookups = {
    'acme/major': found('1.0.0', '2.0.0'),
    'acme/minor': found('1.0.0', '1.4.0'),
    'acme/other': found('1.0.0', '1.2.0'),
    'acme/pre': found('1.0.0', '1.1.0-RC1'),
  };

  const projects = [
    projectOf('app', [
      locked('acme/minor', '1.0.0', { constraint: '^1.0' }),
      locked('acme/major', '1.0.0', { constraint: '^1.0' }),
      locked('acme/other', '1.0.0', { constraint: '^1.0', kind: 'development' }),
    ]),
    projectOf('lib', [locked('acme/minor', '1.0.0', { constraint: '^1.0' })]),
  ];

  const plan = (
    ids: string[],
    options: { includePrerelease?: boolean; lockOnly?: boolean; uris?: string[] } = {},
    over: readonly ProjectSummary[] = projects,
  ): ReturnType<typeof planUpdate> =>
    planUpdate({
      ids,
      lockOnly: options.lockOnly ?? false,
      packages: packagesFor(over, lookups, options.includePrerelease ?? false),
      projects: over,
      projectUris: options.uris ?? over.map((project) => project.uri),
    });

  it('moves the lock of the packages the constraint allows, in one command per project', () => {
    const result = plan(['acme/minor', 'acme/other']);

    assert.deepEqual(changes(result.steps), [
      ['app', { names: ['acme/minor', 'acme/other'], type: 'update' }],
      ['lib', { names: ['acme/minor'], type: 'update' }],
    ]);
    assert.deepEqual(result.steps[0]?.expectations, [
      { before: '1.0.0', name: 'acme/minor', version: '1.4.0' },
      { before: '1.0.0', name: 'acme/other', version: '1.2.0' },
    ]);
  });

  it('requires a new constraint for a package whose update is outside it, one at a time, after the lock moves', () => {
    const result = plan(['acme/major', 'acme/minor']);

    assert.deepEqual(changes(result.steps), [
      ['app', { names: ['acme/minor'], type: 'update' }],
      [
        'app',
        { kind: 'runtime', name: 'acme/major', noUpdate: false, type: 'require', version: '2.0.0' },
      ],
      ['lib', { names: ['acme/minor'], type: 'update' }],
    ]);
    assert.deepEqual(result.skipped, []);
  });

  it('never changes a constraint in bulk, and names what it left', () => {
    const result = plan(['acme/major', 'acme/minor'], { lockOnly: true });

    assert.deepEqual(changes(result.steps), [
      ['app', { names: ['acme/minor'], type: 'update' }],
      ['lib', { names: ['acme/minor'], type: 'update' }],
    ]);
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0]?.name, 'acme/major');
    assert.equal(result.skipped[0]?.project, 'app');
    assert.match(
      result.skipped[0]?.reason ?? '',
      /Needs a new constraint: 2\.0\.0 is outside \^1\.0\./u,
    );
    assert.match(result.skipped[0]?.reason ?? '', /on its own/u);
  });

  it('is scoped to the chosen projects', () => {
    const result = plan(['acme/minor'], {
      uris: [projects[1]?.uri ?? '', 'file:///elsewhere/composer.json'],
    });

    assert.deepEqual(changes(result.steps), [['lib', { names: ['acme/minor'], type: 'update' }]]);
  });

  it('treats a pre-release as needing a new constraint, which only require can give it', () => {
    const only = [projectOf('app', [locked('acme/pre', '1.0.0', { constraint: '^1.0' })])];

    const result = plan(['acme/pre'], { includePrerelease: true }, only);

    assert.deepEqual(changes(result.steps), [
      [
        'app',
        {
          kind: 'runtime',
          name: 'acme/pre',
          noUpdate: false,
          type: 'require',
          version: '1.1.0-RC1',
        },
      ],
    ]);
    assert.deepEqual(
      plan(['acme/pre'], { includePrerelease: true, lockOnly: true }, only).steps,
      [],
    );
  });

  it('leaves a constraint it cannot read to composer update, which cannot rewrite it', () => {
    const only = [projectOf('app', [locked('acme/minor', '1.0.0', { constraint: '^1.0@beta' })])];

    const result = plan(['acme/minor'], { lockOnly: true }, only);

    assert.deepEqual(changes(result.steps), [['app', { names: ['acme/minor'], type: 'update' }]]);
  });

  it('passes over what has nothing to update, without a word', () => {
    const only = [
      projectOf('app', [
        locked('acme/minor', '1.4.0', { constraint: '^1.0' }),
        locked('acme/other', '1.0.0', { constraint: '^1.0', local: true }),
        dependency('acme/major', { constraint: '^1.0' }),
      ]),
    ];

    assert.deepEqual(plan(['acme/minor', 'acme/other', 'acme/major', 'acme/unknown'], {}, only), {
      skipped: [],
      steps: [],
    });
  });

  it('leaves out a package that is declared in both sections, and says why', () => {
    const only = [
      projectOf('app', [
        locked('acme/minor', '1.0.0', { changeBlockedReason: 'Declared twice.' }),
        locked('acme/minor', '1.0.0', {
          changeBlockedReason: 'Declared twice.',
          kind: 'development',
        }),
      ]),
    ];

    const result = plan(['acme/minor'], {}, only);

    assert.deepEqual(result.steps, []);
    assert.equal(result.skipped[0]?.reason, 'Declared twice.');
  });

  it('names each package once however often it is asked for', () => {
    const result = plan(['acme/minor', 'acme/minor']);

    assert.deepEqual(result.steps[0]?.change, { names: ['acme/minor'], type: 'update' });
  });

  it('works on projects it discovered only', () => {
    assert.deepEqual(plan(['acme/minor'], { uris: ['file:///elsewhere/composer.json'] }), {
      skipped: [],
      steps: [],
    });
  });
});

describe('allowDependencyMoves', () => {
  const app = projectOf('app', [locked('acme/one', '1.0.0')]);
  const lib = projectOf('lib', [locked('acme/one', '1.0.0')], { hasLock: false });
  const projects = [app, lib];
  const request = {
    packages: packagesFor(projects, { 'acme/one': found('1.0.0', '2.0.0') }),
    projects,
    projectUris: projects.map((project) => project.uri),
  };

  it('is never in a plan the planner makes by itself', () => {
    const plans = [
      planInstall({ ...request, id: 'acme/one', version: '2.0.0' }),
      planUpdate({ ...request, ids: ['acme/one'], lockOnly: false }),
      planUpdate({ ...request, ids: ['acme/one'], lockOnly: true }),
      planUninstall({ ...request, id: 'acme/one' }),
    ];

    for (const step of plans.flatMap((plan) => plan.steps)) {
      assert.equal('withDependencies' in step.change, false, step.change.type);
    }
  });

  it('lets a step that moves the lock also move its dependencies, and changes nothing else about it', () => {
    const [step] = planInstall({
      ...request,
      id: 'acme/one',
      projectUris: [app.uri],
      version: '2.0.0',
    }).steps;
    const [update] = planUpdate({
      ...request,
      ids: ['acme/one'],
      lockOnly: true,
      packages: packagesFor(projects, { 'acme/one': found('1.0.0', '1.1.0') }),
      projectUris: [app.uri],
    }).steps;

    assert.ok(step && update);
    assert.deepEqual(allowDependencyMoves(step), {
      ...step,
      change: { ...step.change, withDependencies: true },
    });
    assert.deepEqual(allowDependencyMoves(update), {
      ...update,
      change: { ...update.change, withDependencies: true },
    });
    assert.equal('withDependencies' in step.change, false, 'the original step is not changed');
  });

  it('has nothing more to offer a step that already moves its dependencies', () => {
    const [step] = planInstall({
      ...request,
      id: 'acme/one',
      projectUris: [app.uri],
      version: '2.0.0',
    }).steps;
    const allowed = step && allowDependencyMoves(step);

    assert.ok(allowed);
    assert.equal(allowDependencyMoves(allowed), undefined);
  });

  it('has nothing to offer a removal or a manifest-only change, where no dependency can be held', () => {
    const [removal] = planUninstall({ ...request, id: 'acme/one', projectUris: [app.uri] }).steps;
    const [manifestOnly] = planInstall({
      ...request,
      id: 'acme/one',
      projectUris: [lib.uri],
      version: '2.0.0',
    }).steps;

    assert.equal(manifestOnly?.change.type, 'require');
    assert.equal(removal && allowDependencyMoves(removal), undefined);
    assert.equal(manifestOnly && allowDependencyMoves(manifestOnly), undefined);
  });
});

describe('planConsolidate', () => {
  const app = projectOf('app', [locked('acme/one', '1.2.0', { constraint: '^1.2' })]);
  const lib = projectOf('lib', [locked('acme/one', '1.6.1', { constraint: '^1.6' })]);
  const tool = projectOf('tool', [locked('acme/one', '1.4.0', { constraint: '~1.4.0' })]);
  const every = (projects: readonly ProjectSummary[]): string[] =>
    projects.map((project) => project.uri);

  const consolidate = (
    projects: readonly ProjectSummary[],
    overrides: { ids?: string[]; projectUris?: string[] } = {},
  ) =>
    planConsolidate({
      ids: overrides.ids ?? ['acme/one'],
      packages: packagesFor(projects),
      projects,
      projectUris: overrides.projectUris ?? every(projects),
    });

  it('moves each project that differs to the constraint with the highest lower bound', () => {
    const plan = consolidate([app, lib, tool]);

    assert.deepEqual(changes(plan.steps), [
      [
        'app',
        { constraint: '^1.6', kind: 'runtime', name: 'acme/one', noUpdate: false, type: 'require' },
      ],
      [
        'tool',
        { constraint: '^1.6', kind: 'runtime', name: 'acme/one', noUpdate: false, type: 'require' },
      ],
    ]);
    assert.deepEqual(plan.skipped, []);
  });

  it('expects the constraint it wrote to be the one Composer left in the manifest', () => {
    const [step] = consolidate([app, lib]).steps;

    assert.deepEqual(step?.expectations, [{ constraint: '^1.6', name: 'acme/one' }]);
  });

  it('writes the section each project declares the package in, and only the manifest where there is no lock', () => {
    const dev = projectOf('dev', [
      locked('acme/one', '1.0.0', { constraint: '^1.0', kind: 'development' }),
    ]);
    const bare = projectOf(
      'bare',
      [{ constraint: '^1.0', kind: 'runtime', local: false, name: 'acme/one' }],
      {
        hasLock: false,
      },
    );
    const plan = consolidate([lib, dev, bare]);

    assert.deepEqual(changes(plan.steps), [
      [
        'dev',
        {
          constraint: '^1.6',
          kind: 'development',
          name: 'acme/one',
          noUpdate: false,
          type: 'require',
        },
      ],
      [
        'bare',
        { constraint: '^1.6', kind: 'runtime', name: 'acme/one', noUpdate: true, type: 'require' },
      ],
    ]);
  });

  describe('in one command', () => {
    const pair = (name: string, from: string, to: string): [ProjectSummary, ProjectSummary] => [
      projectOf(name, [
        locked('acme/one', '1.2.0', { constraint: `^${from}` }),
        locked('acme/two', '2.0.0', { constraint: '^2.0' }),
        locked('acme/dev', '1.0.0', { constraint: '^1.0', kind: 'development' }),
      ]),
      projectOf('lib', [
        locked('acme/one', '1.6.1', { constraint: `^${to}` }),
        locked('acme/two', '2.4.0', { constraint: '^2.4' }),
        locked('acme/dev', '1.3.0', { constraint: '^1.3', kind: 'development' }),
      ]),
    ];
    const batched = (projects: readonly ProjectSummary[], inOneCommand = true) =>
      planConsolidate({
        ids: ['acme/one', 'acme/two', 'acme/dev'],
        inOneCommand,
        packages: packagesFor(projects),
        projects,
        projectUris: projects.map((project) => project.uri),
      });

    it('is one command per project and section, each package kept with what it expects', () => {
      const plan = batched(pair('app', '1.2', '1.6'));

      assert.deepEqual(changes(plan.steps), [
        [
          'app',
          {
            kind: 'runtime',
            noUpdate: false,
            requirements: [
              { constraint: '^1.6', name: 'acme/one' },
              { constraint: '^2.4', name: 'acme/two' },
            ],
            type: 'require',
          },
        ],
        [
          'app',
          {
            kind: 'development',
            noUpdate: false,
            constraint: '^1.3',
            name: 'acme/dev',
            type: 'require',
          },
        ],
      ]);
      assert.deepEqual(plan.steps[0]?.expectations, [
        { constraint: '^1.6', name: 'acme/one' },
        { constraint: '^2.4', name: 'acme/two' },
      ]);
    });

    it('is one command each, unchanged, unless asked', () => {
      const plan = batched(pair('app', '1.2', '1.6'), false);

      assert.equal(plan.steps.length, 3);
      assert.ok(plan.steps.every((step) => !('requirements' in step.change)));
    });

    it('keeps a project with no lock to its manifest, and keeps projects apart', () => {
      const [app, lib] = pair('app', '1.2', '1.6');
      const bare = { ...app, hasLock: false, name: 'bare', uri: 'file:///bare/composer.json' };
      const plan = batched([app, bare, lib]);

      assert.deepEqual(
        plan.steps.map((step) => [
          step.project.name,
          'requirements' in step.change ? step.change.requirements.length : 1,
          step.change.type === 'require' ? step.change.noUpdate : undefined,
        ]),
        [
          ['app', 2, false],
          ['bare', 2, true],
          ['app', 1, false],
          ['bare', 1, true],
        ],
      );
    });
  });

  it('plans nothing for a project already on that range, however it is spelled', () => {
    const tilde = projectOf('tilde', [locked('acme/one', '1.6.0', { constraint: '~1.6' })]);

    assert.deepEqual(consolidate([lib, tilde]).steps, []);
  });

  it('is scoped to the chosen projects, but still moves them to where all of them are heading', () => {
    const plan = consolidate([app, lib, tool], { projectUris: [app.uri] });

    assert.deepEqual(changes(plan.steps), [
      [
        'app',
        { constraint: '^1.6', kind: 'runtime', name: 'acme/one', noUpdate: false, type: 'require' },
      ],
    ]);
  });

  it('leaves alone a project whose lock is above what the target allows, rather than downgrade it', () => {
    const ahead = projectOf('ahead', [locked('acme/one', '1.9.0', { constraint: '^1.2' })]);
    const narrow = projectOf('narrow', [locked('acme/one', '1.8.2', { constraint: '~1.8.0' })]);
    const plan = consolidate([ahead, narrow]);

    assert.deepEqual(changes(plan.steps), []);
    assert.deepEqual(plan.skipped, [
      {
        name: 'acme/one',
        project: 'ahead',
        reason:
          'It is locked at 1.9.0, which ~1.8.0 does not allow, so consolidating would downgrade it.',
      },
    ]);
  });

  it('moves a project whose lock is below the target, which is what consolidating is for', () => {
    assert.equal(consolidate([app, lib]).steps.length, 1);
  });

  it('leaves out a package whose constraints cannot be compared, and names it and why', () => {
    const odd = projectOf('odd', [locked('acme/one', '1.0.0', { constraint: '^1.0 || ^2.0' })]);
    const plan = consolidate([app, lib, odd]);

    assert.deepEqual(plan.steps, []);
    assert.equal(plan.skipped.length, 1);
    assert.equal(plan.skipped[0]?.name, 'acme/one');
    assert.equal(plan.skipped[0]?.project, undefined);
    assert.match(plan.skipped[0]?.reason ?? '', /\^1\.0 \|\| \^2\.0 in odd/u);
  });

  it('leaves out a project that declares the package in both sections, and says why', () => {
    const both = projectOf('both', [
      locked('acme/one', '1.0.0', { changeBlockedReason: 'Declared twice.', constraint: '^1.0' }),
      locked('acme/one', '1.0.0', {
        changeBlockedReason: 'Declared twice.',
        constraint: '^1.0',
        kind: 'development',
      }),
    ]);
    const plan = consolidate([both, lib]);

    assert.deepEqual(changes(plan.steps), []);
    assert.deepEqual(plan.skipped, [
      { name: 'acme/one', project: 'both', reason: 'Declared twice.' },
    ]);
  });

  it('passes over a package that is already aligned or unknown, without a word', () => {
    assert.deepEqual(
      consolidate(
        [lib, lib].map((p, i) => ({ ...p, name: `p${i}`, uri: `file:///p${i}/composer.json` })),
      ),
      { skipped: [], steps: [] },
    );
    assert.deepEqual(consolidate([app, lib], { ids: ['acme/unknown'] }), {
      skipped: [],
      steps: [],
    });
  });

  it('names each package once however often it is asked for, and works on projects it discovered only', () => {
    assert.equal(consolidate([app, lib], { ids: ['acme/one', 'acme/one'] }).steps.length, 1);
    assert.deepEqual(
      consolidate([app, lib], { projectUris: ['file:///elsewhere/composer.json'] }),
      {
        skipped: [],
        steps: [],
      },
    );
  });
});

/*
 * Holds, as the host plans with them: Update all, Update selected, a row's Update and Consolidate
 * all plan from `HoldStore.without` over the packages. A Composer project shares no lock.
 */
describe('holds, as the host plans with them', () => {
  const app = projectOf('app', [locked('acme/one', '1.2.0', { constraint: '^1.2' })]);
  const lib = projectOf('lib', [locked('acme/one', '1.6.1', { constraint: '^1.6' })]);
  const projects = [app, lib];
  const lookups = { 'acme/one': found('1.2.0', '1.6.1', '1.7.0') };

  async function free(heldIn: readonly ProjectSummary[]) {
    const store = await storeHolding(
      (name) => name.toLowerCase(),
      'ACME/one',
      heldIn.map((project) => project.uri),
    );
    return store.without(packagesFor(projects, lookups));
  }

  it('plans no update of a held package, from Update all, Update selected or its row', async () => {
    const packages = await free([app]);

    for (const lockOnly of [true, false]) {
      const request = { ids: ['acme/one'], lockOnly, projects, projectUris: [app.uri] };
      assert.ok(
        planUpdate({ ...request, packages: packagesFor(projects, lookups) }).steps.length > 0,
        'unheld, it moves',
      );
      assert.deepEqual(planUpdate({ ...request, packages }).steps, []);
    }
  });

  it('updates the package in a project it is not held in', async () => {
    const plan = planUpdate({
      ids: ['acme/one'],
      lockOnly: true,
      packages: await free([app]),
      projects,
      projectUris: [app.uri, lib.uri],
    });

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['lib'],
    );
  });

  it('plans no Consolidate of a held package', async () => {
    const request = { ids: ['acme/one'], projects, projectUris: [app.uri] };

    assert.ok(planConsolidate({ ...request, packages: packagesFor(projects) }).steps.length > 0);
    assert.deepEqual(planConsolidate({ ...request, packages: await free([app]) }).steps, []);
  });

  it('still installs a version chosen in the details: that is an explicit choice', () => {
    const plan = planInstall({
      id: 'acme/one',
      packages: packagesFor(projects),
      projects,
      projectUris: [app.uri],
      version: '1.7.0',
    });

    assert.equal(plan.steps.length, 1);
  });
});
