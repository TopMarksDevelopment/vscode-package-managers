import assert from 'node:assert/strict';

import { allowDependencyMoves, planAddSource, planRemoveSource } from '../extension/changePlan';
import type { ProjectSummary, RepositorySource } from '../shared/model';
import { projectOf } from './support/projects';

const PLANTED = 'PLANTED-plan-S3CR3T-0b7e';
const app = projectOf('app', []);
const lib = projectOf('lib', []);
const projects = [app, lib];

const declaredIn = (
  project: ProjectSummary,
  id: string | undefined,
  overrides: Partial<RepositorySource> = {},
): RepositorySource => ({
  hasCredential: false,
  key: `${project.uri}#${id ?? 'unnamed'}`,
  project: { name: project.name, uri: project.uri },
  queried: true,
  scope: 'project',
  type: 'composer',
  ...(id === undefined ? {} : { id }),
  ...overrides,
});

const global = (id: string): RepositorySource => ({
  hasCredential: false,
  id,
  key: `global#${id}`,
  queried: true,
  scope: 'global',
  type: 'composer',
});

const packagist: RepositorySource = {
  enabled: true,
  hasCredential: false,
  key: 'packagist',
  queried: true,
  scope: 'default',
  type: 'composer',
};

describe('planAddSource', () => {
  const add = (
    overrides: Partial<Parameters<typeof planAddSource>[0]> = {},
  ): ReturnType<typeof planAddSource> =>
    planAddSource({
      address: 'https://repo.acme.test',
      id: 'acme',
      projects,
      projectUri: app.uri,
      sources: [packagist],
      ...overrides,
    });

  it('adds the repository to the chosen project alone, and expects it to be declared afterwards', () => {
    const plan = add();

    assert.deepEqual(plan.skipped, []);
    assert.deepEqual(plan.steps, [
      {
        change: { address: 'https://repo.acme.test/', id: 'acme', type: 'addRepository' },
        expectations: [],
        project: app,
        source: { address: 'https://repo.acme.test/', declared: true, id: 'acme' },
      },
    ]);
  });

  it('ignores a project it did not discover, and says nothing', () => {
    assert.deepEqual(add({ projectUri: 'file:///elsewhere/composer.json' }), {
      skipped: [],
      steps: [],
    });
  });

  it("is not stopped by an id another project declares, which is that project's own", () => {
    assert.equal(add({ sources: [declaredIn(lib, 'acme')] }).steps.length, 1);
  });

  it('refuses an id the project already declares, whatever its type, rather than replace it', () => {
    for (const type of ['composer', 'vcs']) {
      const plan = add({ sources: [declaredIn(app, 'acme', { type })] });

      assert.deepEqual(plan.steps, []);
      assert.equal(plan.skipped.length, 1);
      assert.deepEqual([plan.skipped[0]?.name, plan.skipped[0]?.project], ['acme', 'app']);
      assert.match(plan.skipped[0]?.reason ?? '', /already declares a repository with that id/u);
    }
  });

  it("refuses an id the global config.json declares, which a project's entry would replace for that project", () => {
    const plan = add({ sources: [global('acme')] });

    assert.deepEqual(plan.steps, []);
    assert.match(plan.skipped[0]?.reason ?? '', /global config\.json already declares/u);
    assert.match(plan.skipped[0]?.reason ?? '', /replace it for this project/u);
  });

  it('refuses the id of Packagist, and an id Composer could not be given safely', () => {
    for (const id of ['packagist', 'packagist.org', 'Packagist']) {
      assert.match(add({ id }).skipped[0]?.reason ?? '', /Packagist/u, id);
    }

    for (const id of ['', '--unset', 'a b', '0', 'a/b', 'a;b', 'x'.repeat(65)]) {
      const plan = add({ id });

      assert.deepEqual(plan.steps, [], id);
      assert.match(plan.skipped[0]?.reason ?? '', /id may use only/u, id);
    }
  });

  it('refuses an address that lookups would not ask, and never repeats it', () => {
    for (const address of [
      '',
      'not a url',
      'http://repo.acme.test/',
      'ftp://repo.acme.test/',
      `https://deploy:${PLANTED}@repo.acme.test/`,
      `https://${PLANTED}@repo.acme.test/`,
      `https://repo.acme.test/?a=1&token=${PLANTED}`,
      `https://repo.acme.test/${PLANTED}%20x`,
      `https://repo.acme.test/${PLANTED}`.padEnd(2100, 'a'),
    ]) {
      const plan = add({ address });
      const said = JSON.stringify(plan);

      assert.deepEqual(plan.steps, [], address.slice(0, 40));
      assert.equal(plan.skipped.length, 1);
      assert.equal(said.includes(PLANTED), false, address.slice(0, 40));
      assert.equal(said.includes('repo.acme.test'), false, address.slice(0, 40));
    }

    assert.match(
      add({ address: `https://deploy:${PLANTED}@repo.acme.test/` }).skipped[0]?.reason ?? '',
      /user name or password, which belong in auth\.json/u,
    );
  });

  it('does not decide an id exists because Packagist or an unnamed repository is listed', () => {
    assert.equal(
      add({ sources: [packagist, declaredIn(app, undefined), declaredIn(lib, 'other')] }).steps
        .length,
      1,
    );
  });
});

describe('planRemoveSource', () => {
  const remove = (
    overrides: Partial<Parameters<typeof planRemoveSource>[0]> = {},
  ): ReturnType<typeof planRemoveSource> =>
    planRemoveSource({
      id: 'acme',
      projects,
      projectUri: app.uri,
      sources: [packagist, declaredIn(app, 'acme'), declaredIn(lib, 'other')],
      ...overrides,
    });

  it('removes the repository the project declares under that id, and expects it to be gone', () => {
    assert.deepEqual(remove(), {
      skipped: [],
      steps: [
        {
          change: { id: 'acme', type: 'removeRepository' },
          expectations: [],
          project: app,
          source: { declared: false, id: 'acme' },
        },
      ],
    });
  });

  it("ignores a project it did not discover, an id it did not read and a row that is not the project's", () => {
    for (const request of [
      { projectUri: 'file:///elsewhere/composer.json' },
      { id: 'unknown' },
      { id: 'other' },
      { sources: [global('acme')] },
      { sources: [] },
    ]) {
      assert.deepEqual(remove(request), { skipped: [], steps: [] }, JSON.stringify(request));
    }
  });

  it("removes the project's own repository even when the global config.json uses the same id", () => {
    assert.equal(remove({ sources: [global('acme'), declaredIn(app, 'acme')] }).steps.length, 1);
  });

  it('leaves alone a repository the host said cannot be removed, with the reason it gave', () => {
    const reason = 'A vcs repository is not one this view removes. Edit composer.json.';
    const plan = remove({
      sources: [declaredIn(app, 'acme', { removeBlockedReason: reason, type: 'vcs' })],
    });

    assert.deepEqual(plan.steps, []);
    assert.deepEqual(plan.skipped, [{ name: 'acme', project: 'app', reason }]);
  });

  it('leaves alone an id declared twice in one project, which would leave one behind', () => {
    const plan = remove({ sources: [declaredIn(app, 'acme'), declaredIn(app, 'acme')] });

    assert.deepEqual(plan.steps, []);
    assert.match(plan.skipped[0]?.reason ?? '', /more than once/u);
  });
});

describe('allowDependencyMoves for a repository', () => {
  it('never offers dependencies to move for a repository change', () => {
    for (const step of [
      planAddSource({
        address: 'https://repo.acme.test/',
        id: 'acme',
        projects,
        projectUri: app.uri,
        sources: [],
      }).steps[0],
      planRemoveSource({
        id: 'acme',
        projects,
        projectUri: app.uri,
        sources: [declaredIn(app, 'acme')],
      }).steps[0],
    ]) {
      assert.ok(step);
      assert.equal(allowDependencyMoves(step), undefined);
    }
  });
});
