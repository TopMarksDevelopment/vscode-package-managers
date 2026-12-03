import assert from 'node:assert/strict';

import { applyDetailsAnswer, applySearchAnswer } from '../webview/requests';
import type { DetailsState, SearchState } from '../webview/requests';

interface Hit {
  readonly id: string;
}

const waiting = (requestId: number, results: readonly Hit[] = []): SearchState<Hit> => ({
  errors: [],
  hasMore: false,
  loading: true,
  requestId,
  results,
});

const answer = (requestId: number, ids: string[], overrides = {}) => ({
  append: false,
  errors: [],
  hasMore: false,
  requestId,
  results: ids.map((id) => ({ id })),
  ...overrides,
});

describe('applySearchAnswer', () => {
  it('drops an answer to anything but the latest request', () => {
    assert.equal(applySearchAnswer(waiting(2), answer(1, ['a/a'])), undefined);
    assert.equal(applySearchAnswer(waiting(2), answer(99, ['a/a'])), undefined);
    assert.equal(applySearchAnswer(undefined, answer(1, ['a/a'])), undefined);
  });

  it('shows the answer to the latest request, and stops loading', () => {
    const next = applySearchAnswer(waiting(2), answer(2, ['a/a', 'b/b'], { hasMore: true }));

    assert.deepEqual(next, {
      errors: [],
      hasMore: true,
      loading: false,
      requestId: 2,
      results: [{ id: 'a/a' }, { id: 'b/b' }],
    });
  });

  it('replaces what was shown for a new search, but adds a further page without repeating a result', () => {
    const shown = waiting(2, [{ id: 'a/a' }]);

    assert.deepEqual(
      applySearchAnswer(shown, answer(2, ['b/b']))?.results.map((hit) => hit.id),
      ['b/b'],
    );
    assert.deepEqual(
      applySearchAnswer(shown, answer(2, ['a/a', 'b/b'], { append: true }))?.results.map(
        (hit) => hit.id,
      ),
      ['a/a', 'b/b'],
    );
  });

  it('tells results apart the way the manager says, so NuGet ids can ignore case', () => {
    const shown = waiting(2, [{ id: 'Newtonsoft.Json' }]);
    const ignoringCase = (hit: Hit): string => hit.id.toLowerCase();

    assert.equal(
      applySearchAnswer(shown, answer(2, ['newtonsoft.json'], { append: true }), ignoringCase)
        ?.results.length,
      1,
    );
    assert.equal(
      applySearchAnswer(shown, answer(2, ['newtonsoft.json'], { append: true }))?.results.length,
      2,
    );
  });

  it('carries the errors of the answer', () => {
    assert.deepEqual(
      applySearchAnswer(waiting(1), answer(1, [], { errors: ['Packagist answered 503.'] }))?.errors,
      ['Packagist answered 503.'],
    );
  });
});

interface Package {
  readonly selected?: { readonly version: string };
}

const asking = (
  requestId: number,
  overrides: Partial<DetailsState<Package>> = {},
): DetailsState<Package> => ({ id: 'a/a', loading: true, requestId, ...overrides });

describe('applyDetailsAnswer', () => {
  it('drops an answer to anything but the latest request', () => {
    assert.equal(applyDetailsAnswer(asking(2), { details: {}, requestId: 1 }), undefined);
    assert.equal(applyDetailsAnswer(undefined, { details: {}, requestId: 1 }), undefined);
  });

  it('shows the details, stops loading, and adopts the version the host chose when none was asked for', () => {
    assert.deepEqual(
      applyDetailsAnswer(asking(1), { details: { selected: { version: '1.2.3' } }, requestId: 1 }),
      {
        data: { selected: { version: '1.2.3' } },
        id: 'a/a',
        loading: false,
        requestId: 1,
        version: '1.2.3',
      },
    );
  });

  it('keeps the version the user asked for over the one the host chose', () => {
    const next = applyDetailsAnswer(asking(1, { version: '2.0.0' }), {
      details: { selected: { version: '1.2.3' } },
      requestId: 1,
    });

    assert.equal(next?.version, '2.0.0');
  });

  it('keeps the details already shown when the answer is only an error', () => {
    const data = { selected: { version: '1.2.3' } };
    const next = applyDetailsAnswer(asking(2, { data, version: '1.2.3' }), {
      error: 'Not found on Packagist.',
      requestId: 2,
    });

    assert.deepEqual(next, {
      data,
      error: 'Not found on Packagist.',
      id: 'a/a',
      loading: false,
      requestId: 2,
      version: '1.2.3',
    });
  });

  it('has no details, and no version, when nothing was ever found', () => {
    assert.deepEqual(applyDetailsAnswer(asking(1), { error: 'Not found.', requestId: 1 }), {
      error: 'Not found.',
      id: 'a/a',
      loading: false,
      requestId: 1,
    });
  });
});
