import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import {
  appliesTo,
  composeRepositories,
  parseRepositories,
  placeOf,
  queryability,
  routeFor,
  usableAddress,
  usesPackagist,
} from '../extension/repositories';
import type { DeclaredRepository, RepositoryDirective } from '../extension/repositories';

const composer = (url: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'composer',
  url,
  ...extra,
});

const slotsOf = (project: unknown, global: unknown = []): ReturnType<typeof composeRepositories> =>
  composeRepositories([
    { directives: parseRepositories(global), origin: 'global' },
    { directives: parseRepositories(project), origin: 'project' },
  ]);

const labels = (slots: ReturnType<typeof composeRepositories>): string[] =>
  slots.map((slot) => slot.label);

describe('parseRepositories', () => {
  it('reads a list and a map, and gives only the map entries an id', () => {
    const list = parseRepositories([composer('https://a.test'), { type: 'vcs', url: 'x' }]);
    const map = parseRepositories({ acme: composer('https://a.test') });

    assert.deepEqual(
      list.map((directive) => directive.kind === 'add' && directive.repository.id),
      [undefined, undefined],
    );
    assert.equal(map[0]?.kind === 'add' && map[0].repository.id, 'acme');
  });

  it('gives a list entry the id it is named by, which is how Composer files one it adds', () => {
    const [added, unnamed, both] = parseRepositories([
      { name: 'acme', ...composer('https://a.test') },
      { name: '', ...composer('https://b.test') },
      { name: 'ignored', ...composer('https://c.test') },
    ]);
    const keyed = parseRepositories({ acme: { name: 'other', ...composer('https://a.test') } });

    assert.equal(added?.kind === 'add' && added.repository.id, 'acme');
    assert.equal(unnamed?.kind === 'add' && unnamed.repository.id, undefined);
    assert.equal(both?.kind === 'add' && both.repository.id, 'ignored');
    // The key is what Composer files a map entry under, so it wins over a name beside it.
    assert.equal(keyed[0]?.kind === 'add' && keyed[0].repository.id, 'acme');
  });

  it('does not take a list entry’s name as the key Composer merges by, which is its position', () => {
    const [added] = parseRepositories([{ name: 'acme', ...composer('https://a.test') }]);

    assert.equal(added?.kind === 'add' && added.name, undefined);
  });

  it('says where Composer addresses an entry by place: its index in a list, or a number it used as a key', () => {
    const list = parseRepositories([
      { name: 'acme', ...composer('https://a.test') },
      composer('https://b.test'),
    ]);
    const map = parseRepositories({ acme: composer('https://a.test') });

    assert.deepEqual(
      list.map((directive) => directive.kind === 'add' && directive.repository.position),
      ['0', '1'],
    );
    assert.equal(map[0]?.kind === 'add' && map[0].repository.position, undefined);
  });

  it('reads a numeric key as a position, which is what Composer 2.7 and 2.8 turn a list into', () => {
    // `composer config repositories.x …` on a list wrote this: the entries keep their name inside.
    const [named, unnamed, keyed, disabled] = parseRepositories({
      '0': { name: 'acme', ...composer('https://a.test') },
      '1': composer('https://b.test'),
      other: composer('https://c.test'),
      'packagist.org': false,
    });

    assert.equal(named?.kind === 'add' && named.repository.id, 'acme');
    assert.equal(named?.kind === 'add' && named.repository.position, '0');
    // A position is not the key Composer merges by.
    assert.equal(named?.kind === 'add' && named.name, undefined);
    assert.equal(unnamed?.kind === 'add' && unnamed.repository.id, undefined);
    assert.equal(unnamed?.kind === 'add' && unnamed.repository.position, '1');
    assert.equal(keyed?.kind === 'add' && keyed.repository.id, 'other');
    assert.equal(keyed?.kind === 'add' && keyed.repository.position, undefined);
    assert.deepEqual(disabled, { kind: 'disable', name: 'packagist.org' });
  });

  it('does not read a numeric key set to false as switching a repository off', () => {
    assert.deepEqual(parseRepositories({ '2': false }), []);
  });

  it('keeps an address only where it is used, so none that could hold a credential is held', () => {
    const kept = parseRepositories([
      { type: 'composer', url: 'https://repo.test/path?token=abc' },
      { type: 'composer', url: 'https://user:pw@repo.test' },
      { type: 'composer', url: 'http://remote.test' },
      { type: 'composer' },
      { type: 'vcs', url: 'https://github.com/acme/x.git?key=abc' },
      { type: 'path', url: '../packages/*' },
    ]).flatMap((directive) => (directive.kind === 'add' ? [directive.repository] : []));

    assert.deepEqual(
      kept.map((repository) => repository.url),
      [
        'https://repo.test/path?token=abc',
        undefined,
        undefined,
        undefined,
        undefined,
        '../packages/*',
      ],
    );
    assert.deepEqual(
      kept.map((repository) => repository.addressProblem),
      [
        undefined,
        'its address holds a user name or password, which belong in auth.json',
        'its address is not https, or http to this machine',
        'it has no address',
        undefined,
        undefined,
      ],
    );
    assert.doesNotMatch(JSON.stringify(kept), /user:pw|key=abc|\/acme\/x/u);
  });

  it('says where a repository is by its host or folder, and never by anything a credential could be in', () => {
    const place = (type: string, url: unknown): string | undefined => placeOf(type, url).place;

    assert.equal(
      place('composer', 'https://Repo.Acme.test:8443/p/a?token=abc#x'),
      'repo.acme.test:8443',
    );
    assert.equal(place('composer', 'https://user:pw@repo.acme.test/p'), 'repo.acme.test');
    assert.equal(place('vcs', 'ssh://git:pw@git.acme.test/acme/x.git'), 'git.acme.test');
    assert.equal(place('vcs', 'git@github.com:acme/x.git'), 'github.com');
    assert.equal(place('vcs', 'deploy:pw@git.acme.test:acme/x.git'), 'git.acme.test');
    assert.equal(place('vcs', 'https://github.com/acme/x.git?key=abc'), 'github.com');
    assert.equal(place('path', '../packages/*'), '../packages/*');
    assert.equal(place('artifact', 'C:\\zips'), 'C:\\zips');
    assert.equal(place('path', '../'.repeat(100)), undefined);
    assert.equal(place('package', undefined), undefined);
    assert.equal(place('composer', 42), undefined);
    assert.equal(place('composer', ''), undefined);
    assert.equal(place('composer', 'not a url'), undefined);

    for (const url of ['https://user:pw@repo.acme.test/p', 'deploy:pw@git.acme.test:x/y.git']) {
      assert.doesNotMatch(JSON.stringify(placeOf('vcs', url)), /pw|deploy|user/u);
    }
  });

  it('reads {"name": false} as switching a repository off, in a list or a map', () => {
    for (const value of [
      [{ 'packagist.org': false }],
      { 'packagist.org': false },
      [{ packagist: false }],
    ]) {
      assert.equal(parseRepositories(value)[0]?.kind, 'disable', JSON.stringify(value));
    }

    assert.deepEqual(
      parseRepositories(['no', 7, null, { url: 'x' }, { type: 3 }, { a: true }]),
      [],
    );
  });

  it('reads only, exclude and canonical, and refuses the combinations Composer refuses', () => {
    const read = (extra: Record<string, unknown>): DeclaredRepository | undefined => {
      const [directive] = parseRepositories([composer('https://a.test', extra)]);
      return directive?.kind === 'add' ? directive.repository : undefined;
    };

    assert.deepEqual(read({ only: ['acme/*'] })?.only, ['acme/*']);
    assert.equal(read({ canonical: false })?.canonical, false);
    assert.match(
      read({ only: ['a/b'], exclude: ['c/d'] })?.invalid ?? '',
      /both only and exclude/u,
    );
    assert.match(read({ only: 'acme/*' })?.invalid ?? '', /list of package names/u);
    assert.match(read({ canonical: 'no' })?.invalid ?? '', /canonical/u);
  });
});

describe('composeRepositories', () => {
  it("orders the project's repositories, then the global ones, then Packagist", () => {
    const slots = slotsOf(
      { first: composer('https://1.test'), second: composer('https://2.test') },
      { global: composer('https://g.test') },
    );

    assert.deepEqual(labels(slots), ['first', 'second', 'global', 'Packagist']);
    assert.deepEqual(
      slots.map((slot) => slot.origin),
      ['project', 'project', 'global', 'default'],
    );
  });

  it('keeps the order a list declares, and numbers an entry that has no id', () => {
    const slots = slotsOf([{ type: 'vcs', url: 'a' }, composer('https://b.test')]);

    assert.deepEqual(labels(slots), ['vcs repository 1', 'composer repository 2', 'Packagist']);
  });

  it('switches Packagist off for the project that says so, whichever way it says it', () => {
    for (const value of [
      { 'packagist.org': false },
      [{ packagist: false }],
      { packagist: false },
    ]) {
      assert.equal(usesPackagist(slotsOf(value)), false, JSON.stringify(value));
    }

    assert.equal(usesPackagist(slotsOf({}, { 'packagist.org': false })), false);
    assert.equal(usesPackagist(slotsOf([{ 'packagist.org': true }])), true);
  });

  it('does not let {"name": false} switch off a list entry of that name, as Composer does not', () => {
    const slots = slotsOf([{ name: 'acme', ...composer('https://a.test') }, { acme: false }]);

    assert.deepEqual(labels(slots), ['acme', 'Packagist']);
  });

  it('lets a project switch off a global repository by name, and replace one where it stands', () => {
    const global = { a: composer('https://ga.test'), b: composer('https://gb.test') };

    assert.deepEqual(labels(slotsOf({ a: false }, global)), ['b', 'Packagist']);
    assert.deepEqual(
      labels(slotsOf({ own: composer('https://own.test'), b: { type: 'vcs', url: 'x' } }, global)),
      ['own', 'a', 'b', 'Packagist'],
    );
  });

  it('treats a composer repository on packagist.org as Packagist, in the place it is declared', () => {
    const slots = slotsOf([
      composer('https://private.test'),
      composer('https://repo.packagist.org'),
    ]);

    assert.deepEqual(labels(slots), ['composer repository 1', 'Packagist']);
    assert.equal(usesPackagist(slots), true);
    assert.equal(slots.filter((slot) => slot.packagist).length, 1);
  });
});

describe('usableAddress', () => {
  it('allows https, and http only to this machine', () => {
    for (const url of [
      'https://repo.test',
      'http://localhost:8080',
      'http://127.0.0.1:9',
      'http://[::1]/x',
    ]) {
      assert.equal(usableAddress(url).ok, true, url);
    }

    for (const url of [
      'http://repo.test',
      'ftp://repo.test',
      'git@github.com:a/b',
      '',
      undefined,
    ]) {
      assert.equal(usableAddress(url).ok, false, String(url));
    }
  });

  it('refuses an address that holds a user name or password, without repeating it', () => {
    const result = usableAddress('https://user:hunter2@repo.test');

    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /hunter2|user:/u);
  });
});

describe('queryability', () => {
  const declared = (value: unknown): DeclaredRepository => {
    const [directive] = parseRepositories([value]);
    assert.equal(directive?.kind, 'add');
    return (directive as Extract<RepositoryDirective, { kind: 'add' }>).repository;
  };

  it('asks only a composer repository at a usable address', () => {
    assert.deepEqual(queryability(declared(composer('https://r.test'))), {
      ok: true,
      url: 'https://r.test/',
    });

    for (const type of ['vcs', 'git', 'github', 'path', 'artifact', 'package', 'pear']) {
      const answer = queryability(declared({ type, url: 'https://r.test' }));
      assert.equal(answer.ok, false, type);
      assert.match(answer.ok ? '' : answer.reason, new RegExp(`${type} repositories`, 'u'));
    }

    assert.equal(queryability(declared(composer('http://r.test'))).ok, false);
    assert.equal(queryability(declared({ type: 'composer' })).ok, false);
  });
});

describe('appliesTo', () => {
  const repository = (extra: Record<string, unknown>): DeclaredRepository =>
    (
      parseRepositories([composer('https://r.test', extra)])[0] as {
        repository: DeclaredRepository;
      }
    ).repository;

  it('lets everything through when neither only nor exclude is set', () => {
    assert.equal(appliesTo(repository({}), 'any/thing'), true);
  });

  it('matches only and exclude as Composer does: case-insensitively, with * for any run', () => {
    const only = repository({ only: ['acme/*', 'other/exact'] });

    assert.equal(appliesTo(only, 'acme/anything'), true);
    assert.equal(appliesTo(only, 'ACME/Anything'), true);
    assert.equal(appliesTo(only, 'other/exact'), true);
    assert.equal(appliesTo(only, 'other/exactly'), false);
    assert.equal(appliesTo(only, 'someone/else'), false);

    const exclude = repository({ exclude: ['acme/*'] });

    assert.equal(appliesTo(exclude, 'acme/x'), false);
    assert.equal(appliesTo(exclude, 'monolog/monolog'), true);
  });

  it('matches in time that does not grow with the number of stars in a pattern', () => {
    // A hostile composer.json writes the pattern and the names it is tried against.
    const name = `${'a'.repeat(30)}/${'a'.repeat(30)}`;
    const only = repository({ only: [`${'a*'.repeat(8)}b`] });
    const exclude = repository({ exclude: [`${'*a'.repeat(8)}*b`, 'acme/*'] });

    assertFast('only', () => assert.equal(appliesTo(only, name), false));
    assertFast('exclude', () => assert.equal(appliesTo(exclude, name), true));
    assert.equal(appliesTo(repository({ only: ['a*a*a*b'] }), 'aXaXaXb'), true);
    assert.equal(appliesTo(repository({ only: ['*a*b*'] }), 'xx/bbb'), false);
    assert.equal(appliesTo(repository({ only: ['*b*a*'] }), 'xx/bbaaa'), true);
    assert.equal(appliesTo(repository({ only: ['a*b'] }), 'a/b'), true);
    assert.equal(appliesTo(repository({ only: ['a*b'] }), 'a/bc'), false);
  });

  it('does not read a character in a name as pattern syntax', () => {
    const only = repository({ only: ['acme/a.b', 'acme/c+d'] });

    assert.equal(appliesTo(only, 'acme/a.b'), true);
    assert.equal(appliesTo(only, 'acme/axb'), false);
    assert.equal(appliesTo(only, 'acme/ccd'), false);
  });
});

describe('routeFor', () => {
  const route = (project: unknown, name = 'acme/x', global: unknown = [], ignored = 0) =>
    routeFor(name, slotsOf(project, global), ignored);
  const kinds = (steps: ReturnType<typeof route>['steps']): string[] =>
    steps.map((step) => (step.kind === 'repository' ? `repository:${step.label}` : step.kind));

  it('asks the project repositories in declared order, then Packagist', () => {
    const { steps } = route({ one: composer('https://1.test'), two: composer('https://2.test') });

    assert.deepEqual(kinds(steps), ['repository:one', 'repository:two', 'packagist']);
  });

  it('leaves out a repository whose only or exclude does not let the package through', () => {
    const project = {
      mine: composer('https://m.test', { only: ['acme/*'] }),
      other: composer('https://o.test', { exclude: ['acme/*'] }),
    };

    assert.deepEqual(kinds(route(project, 'acme/x').steps), ['repository:mine', 'packagist']);
    assert.deepEqual(kinds(route(project, 'monolog/monolog').steps), [
      'repository:other',
      'packagist',
    ]);
  });

  it('keeps a repository it cannot ask as a step that may hold the package', () => {
    const { steps } = route([{ type: 'vcs', url: 'https://github.com/a/b' }]);

    assert.deepEqual(kinds(steps), ['unqueried', 'packagist']);
    assert.equal(steps[0]?.kind === 'unqueried' && steps[0].claims, false);
  });

  it('says a repository it cannot ask claims the package only when its only names it', () => {
    const { steps } = route([{ type: 'vcs', url: 'https://x.test', only: ['acme/*'] }], 'acme/x');

    assert.equal(steps[0]?.kind === 'unqueried' && steps[0].claims, true);
  });

  it('keeps a repository with unusable options as one it cannot ask, whatever its only says', () => {
    const { steps } = route([composer('https://r.test', { only: ['a/b'], exclude: ['c/d'] })]);

    assert.equal(steps[0]?.kind, 'unqueried');
    assert.equal(steps[0]?.kind === 'unqueried' && steps[0].claims, false);
  });

  describe('a project’s own entry for Packagist', () => {
    const packagist = (extra: Record<string, unknown>): Record<string, unknown> => ({
      'packagist.org': composer('https://repo.packagist.org', extra),
    });

    it('is left out of the route of a package its exclude names, as Composer leaves it out', () => {
      const project = packagist({ exclude: ['acme/*'] });

      assert.deepEqual(kinds(route(project, 'acme/x').steps), []);
      assert.deepEqual(kinds(route(project, 'monolog/monolog').steps), ['packagist']);
    });

    it('is asked only for the packages its only names', () => {
      const project = { r: composer('https://r.test'), ...packagist({ only: ['psr/*'] }) };

      assert.deepEqual(kinds(route(project, 'psr/log').steps), ['repository:r', 'packagist']);
      assert.deepEqual(kinds(route(project, 'acme/x').steps), ['repository:r']);
    });

    it('does not end the search when it is not canonical, and keeps the address it was given out of the slot', () => {
      const slots = slotsOf(
        packagist({ canonical: false, url: 'https://repo.packagist.org/?k=1' }),
      );
      const [step] = routeFor('acme/x', slots, 0).steps;

      assert.deepEqual(step, { canonical: false, kind: 'packagist' });
      assert.doesNotMatch(JSON.stringify(slots), /repo\.packagist|k=1/u);
    });

    it('is an entry that cannot be asked while its options are ones Composer refuses', () => {
      const { steps } = route(packagist({ only: ['a/b'], exclude: ['c/d'] }));

      assert.equal(steps[0]?.kind, 'unqueried');
      assert.equal(steps[0]?.kind === 'unqueried' && steps[0].label, 'Packagist');
    });

    it('says Packagist is among what leaves the package out, and not that it is switched off', () => {
      const { emptyReason } = route(packagist({ exclude: ['acme/*'] }), 'acme/x');

      assert.match(emptyReason ?? '', /Packagist included/u);
      assert.doesNotMatch(emptyReason ?? '', /switched off/u);
    });

    it('gives a route that differs in whether Packagist is canonical a different key', () => {
      assert.notEqual(route(packagist({})).key, route(packagist({ canonical: false })).key);
      assert.equal(route(packagist({})).key, route({}).key);
    });
  });

  it('has no steps, and says why, when Packagist is off and nothing else applies', () => {
    const none = route({ 'packagist.org': false });
    const filtered = route({
      'packagist.org': false,
      r: composer('https://r.test', { only: ['z/*'] }),
    });

    assert.deepEqual(none.steps, []);
    assert.match(none.emptyReason ?? '', /Packagist is switched off/u);
    assert.deepEqual(filtered.steps, []);
    assert.match(filtered.emptyReason ?? '', /only or exclude/u);
  });

  it('gives routes that differ in what they ask different keys, and the same route the same key', () => {
    const a = route({ r: composer('https://r.test') }).key;

    assert.equal(route({ r: composer('https://r.test') }).key, a);
    assert.notEqual(route({ r: composer('https://other.test') }).key, a);
    assert.notEqual(route({ r: composer('https://r.test', { canonical: false }) }).key, a);
    assert.notEqual(route({ r: composer('https://r.test') }, 'acme/x', [], 2).key, a);
  });
});
