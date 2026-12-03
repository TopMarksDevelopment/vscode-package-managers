import assert from 'node:assert/strict';

import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { IndexBook } from '../extension/indexes';
import type { ProjectIndex, RouteContext } from '../extension/routes';
import { isPyPi, routeOf } from '../extension/routes';
import type { UserConfiguration, UserIndex } from '../extension/userConfig';
import { NO_USER_CONFIGURATION } from '../extension/userConfig';

const FILE = { display: 'app/pyproject.toml', uri: '/ws/app/pyproject.toml' };
const LOCK = { display: 'app/uv.lock', uri: '/ws/app/uv.lock' };
const userOf = (tool: 'pip' | 'uv', ...indexes: UserIndex[]): UserConfiguration => ({
  ...NO_USER_CONFIGURATION,
  [tool]: { indexes, noIndex: false },
});
const context = (
  overrides: Partial<RouteContext> & { user?: UserConfiguration } = {},
): RouteContext => {
  const { user, ...rest } = overrides;

  return {
    book: new IndexBook({ trusted: rest.trusted ?? true, user: user ?? NO_USER_CONFIGURATION }),
    indexes: [],
    lock: LOCK,
    tool: 'uv',
    trusted: true,
    uvToml: false,
    ...rest,
  };
};
/** Declares a workspace index in a context's book, as discovery does. */
const declared = (
  target: RouteContext,
  address: string,
  options: Partial<Omit<ProjectIndex, 'declared'>> = {},
): ProjectIndex => ({
  declared: target.book.declare(
    {
      address,
      kind: 'Index',
      tool: target.tool,
      ...(options.name === undefined ? {} : { name: options.name }),
    },
    FILE,
  ),
  default: false,
  explicit: false,
  supplemental: false,
  ...options,
});
const withIndexes = (
  base: RouteContext,
  ...entries: [string, Partial<Omit<ProjectIndex, 'declared'>>?][]
): RouteContext => ({
  ...base,
  indexes: entries.map(([address, options]) => declared(base, address, options)),
});
const BASE = context();

const PYPI = { address: 'https://pypi.org/simple', kind: 'registry' } as const;
const reason = (route: ReturnType<typeof routeOf>): string =>
  route.kind === 'skipped' ? route.reason : '';
const stages = (route: ReturnType<typeof routeOf>): string =>
  route.kind === 'indexes' ? route.route : route.kind;

describe('where a dependency is looked up', () => {
  it('is PyPI when nothing says otherwise', () => {
    assert.deepEqual(routeOf({}, undefined, BASE), { kind: 'pypi' });
    assert.deepEqual(routeOf({}, PYPI, BASE), { kind: 'pypi' });
    assert.deepEqual(routeOf({}, { kind: 'none' }, { ...BASE, tool: 'poetry' }), { kind: 'pypi' });
  });

  it('knows PyPI by its exact address and nothing that resembles it', () => {
    for (const address of [
      'https://pypi.org/simple',
      'https://pypi.org/simple/',
      'HTTPS://PYPI.ORG/simple/',
    ]) {
      assert.equal(isPyPi(address), true, address);
    }

    for (const address of [
      'http://pypi.org/simple/',
      'https://pypi.org.example.test/simple/',
      'https://user@pypi.org/simple/',
      'https://pypi.org:8443/simple/',
      'https://pypi.org/simple/../other',
      'https://pypi.org/simple/?x=1',
      'https://test.pypi.org/simple/',
      'https://pypi.org/legacy/',
      'pypi.org/simple',
      '',
    ]) {
      assert.equal(isPyPi(address), false, address);
    }
  });

  it('asks a uv project’s indexes in order and stops at the first, with the default index last', () => {
    const corp = withIndexes(context(), ['https://corp.example.test/simple']);
    const replaced = withIndexes(
      context(),
      ['https://extra.example.test/simple'],
      ['https://mirror.example.test/simple', { default: true }],
      ['https://only.example.test/simple', { explicit: true, name: 'only' }],
    );

    assert.equal(stages(routeOf({}, undefined, corp)), 'i1>pypi');
    assert.equal(stages(routeOf({}, undefined, replaced)), 'i1>i2');
    assert.equal(stages(routeOf({ index: 'only' }, undefined, replaced)), 'i3');
  });

  it('puts the user’s own uv indexes after the project’s, and lets the user’s default stand in for PyPI', () => {
    const user = userOf(
      'uv',
      {
        address: 'https://mine.example.test/simple',
        default: false,
        name: 'mine',
        origin: 'environment',
      },
      { address: 'https://mirror.example.test/simple', default: true, origin: 'file' },
    );
    const plain = context({ user });
    const project = withIndexes(context({ user }), ['https://corp.example.test/simple']);

    assert.equal(stages(routeOf({}, undefined, plain)), 'i1>i2');
    assert.equal(stages(routeOf({}, undefined, project)), 'i3>i1>i2');
    assert.equal(stages(routeOf({ index: 'mine' }, undefined, plain)), 'i1');
    // Poetry reads none of it, and pip reads only pip's.
    assert.deepEqual(routeOf({}, undefined, context({ tool: 'poetry', user })), { kind: 'pypi' });
    assert.deepEqual(routeOf({}, undefined, context({ tool: 'pip', user })), { kind: 'pypi' });
  });

  it('asks Poetry’s primary sources together, PyPI only when none is named, and a supplemental one after', () => {
    const poetry = context({ tool: 'poetry' });
    const sources = withIndexes(
      poetry,
      ['https://corp.example.test/simple', { name: 'corp' }],
      ['https://pypi.org/simple/', { name: 'pypi' }],
      ['https://extra.example.test/simple', { supplemental: true }],
      ['https://only.example.test/simple', { explicit: true, name: 'only' }],
    );
    const onlyPrimary = withIndexes(context({ tool: 'poetry' }), [
      'https://corp.example.test/simple',
    ]);
    const onlySupplemental = withIndexes(context({ tool: 'poetry' }), [
      'https://extra.example.test/simple',
      { supplemental: true },
    ]);

    assert.equal(stages(routeOf({}, undefined, sources)), 'i1,pypi>i2');
    assert.equal(stages(routeOf({ index: 'only' }, undefined, sources)), 'i3');
    assert.equal(stages(routeOf({}, undefined, onlyPrimary)), 'i1');
    assert.equal(stages(routeOf({}, undefined, onlySupplemental)), 'pypi>i1');
    // A poetry.lock entry with no source is a package from PyPI.
    assert.deepEqual(routeOf({}, { kind: 'none' }, sources), { kind: 'pypi' });
  });

  it('asks pip’s index and every extra index together, the file’s before the user’s', () => {
    const user = userOf(
      'pip',
      { address: 'https://mirror.example.test/simple', default: true, origin: 'file' },
      { address: 'https://extra.example.test/simple', default: false, origin: 'environment' },
    );
    const plain = context({ tool: 'pip', user });
    const file = withIndexes(
      context({ tool: 'pip', user }),
      ['https://corp.example.test/simple', { default: true }],
      ['https://more.example.test/simple'],
    );
    const extraOnly = withIndexes(context({ tool: 'pip' }), ['https://more.example.test/simple']);

    assert.equal(stages(routeOf({}, undefined, plain)), 'i1,i2');
    assert.equal(stages(routeOf({}, undefined, file)), 'i3,i4,i2');
    assert.equal(stages(routeOf({}, undefined, extraOnly)), 'pypi,i1');
    assert.deepEqual(routeOf({}, undefined, context({ tool: 'uv', user })), { kind: 'pypi' });
  });

  it('believes a lock about where a version came from before any configuration', () => {
    const corp = withIndexes(context(), ['https://corp.example.test/simple']);
    const elsewhere = { address: 'https://locked.example.test/simple', kind: 'registry' } as const;

    assert.deepEqual(routeOf({}, PYPI, corp), { kind: 'pypi' });
    assert.equal(stages(routeOf({}, elsewhere, corp)), 'i2');
    assert.equal(
      stages(routeOf({}, { address: 'https://corp.example.test/simple/', kind: 'registry' }, corp)),
      'i1',
      'the same address is the same index',
    );
  });

  it('never asks PyPI in place of an index that cannot be asked', () => {
    const cases: [string, RegExp][] = [
      ['http://corp.example.test/simple', /plain http to another machine/u],
      ['file:///srv/wheels', /a folder or a file/u],
      ['../wheels', /not one this view can read, or is a folder/u],
      ['https://corp.example.test/simple?token=abc', /a query or a fragment/u],
    ];

    for (const [address, expected] of cases) {
      for (const tool of ['uv', 'poetry', 'pip'] as const) {
        const route = routeOf({}, undefined, withIndexes(context({ tool }), [address]));

        assert.equal(route.kind, 'skipped', `${tool} ${address}`);
        assert.match(reason(route), expected);
      }
    }

    assert.match(
      reason(routeOf({ index: 'gone' }, undefined, BASE)),
      /pinned to the index gone, which nothing this view reads declares/u,
    );
    assert.equal(
      stages(routeOf({}, undefined, withIndexes(context(), ['http://127.0.0.1:8080/simple']))),
      'i1>pypi',
      'plain http to this machine is asked',
    );
  });

  it('reads nothing of a workspace’s indexes until the workspace is trusted', () => {
    const untrusted = context({ trusted: false });
    const own = withIndexes(untrusted, ['https://corp.example.test/simple', { name: 'corp' }]);
    const elsewhere = { address: 'https://locked.example.test/simple', kind: 'registry' } as const;

    assert.match(reason(routeOf({}, undefined, own)), /not read until the workspace is trusted/u);
    assert.match(
      reason(routeOf({ index: 'corp' }, undefined, own)),
      /not read until the workspace is trusted/u,
    );
    assert.match(
      reason(routeOf({}, elsewhere, untrusted)),
      /came from locked\.example\.test.*not followed until/u,
    );
    assert.deepEqual(routeOf({}, PYPI, own), { kind: 'pypi' });
    assert.deepEqual(routeOf({}, { kind: 'none' }, { ...own, tool: 'poetry' }), { kind: 'pypi' });
    assert.deepEqual(
      untrusted.book.sources([]).map((row) => row.key),
      ['pypi'],
    );
    // The user's own indexes are asked all the same, without a credential.
    assert.equal(
      stages(
        routeOf(
          {},
          undefined,
          context({
            trusted: false,
            user: userOf('uv', {
              address: 'https://u:p@mine.example.test/simple',
              default: true,
              origin: 'environment',
            }),
          }),
        ),
      ),
      'i1',
    );
  });

  it('does not read a workspace uv.toml, and so looks nothing up that it could send elsewhere', () => {
    const beside = context({ uvToml: true });

    assert.match(reason(routeOf({}, undefined, beside)), /uv reads a uv\.toml for this project/u);
    assert.deepEqual(routeOf({}, PYPI, beside), { kind: 'pypi' });
  });

  it('is nothing at all where pip is told --no-index, by the file or by the user', () => {
    assert.match(
      reason(routeOf({}, undefined, context({ noIndex: true, tool: 'pip' }))),
      /--no-index/u,
    );
    assert.match(
      reason(
        routeOf(
          {},
          undefined,
          context({
            tool: 'pip',
            user: { ...NO_USER_CONFIGURATION, pip: { indexes: [], noIndex: true } },
          }),
        ),
      ),
      /own pip configuration says no-index/u,
    );
  });

  it('says only the host of an index, and nothing else of an address, in a route or a reason', () => {
    const secret = 'hunter2-secret';
    const hostile = withIndexes(
      context(),
      [`https://user:${secret}@corp.example.test/${secret}/simple`],
      [`http://user:${secret}@far.example.test/${secret}/`],
      [`${secret} not an address`],
    );
    const routes = [
      routeOf({}, undefined, hostile),
      routeOf(
        {},
        {
          address: `https://user:${secret}@corp.example.test/${secret}/simple?token=${secret}`,
          kind: 'registry',
        },
        context(),
      ),
      routeOf({}, { address: `${secret} not an address`, kind: 'registry' }, context()),
      routeOf(
        {},
        { address: `https://u:${secret}@x.example.test/${secret}`, kind: 'registry' },
        context({ trusted: false }),
      ),
      routeOf({ index: 'x'.repeat(500) }, undefined, BASE),
    ];

    assertNoLeak(leakPattern(secret), { routes, sources: hostile.book.sources([]) });
    assert.match(reason(routes[1] as ReturnType<typeof routeOf>), /corp\.example\.test/u);
    assert.ok(reason(routes[4] as ReturnType<typeof routeOf>).length < 200);
  });
});
