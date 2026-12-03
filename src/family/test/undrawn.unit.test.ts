import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { selectorsOf, sortUndrawn } from './support/undrawn';

const root = path.join(__dirname, '..', '..', '..');
const requireFixture = createRequire(__filename);

interface Fixture {
  readonly notDrawn?: Readonly<Record<string, string>>;
}

describe('the colour rules an audit scenario did not draw', () => {
  it('splits them into those with a reason, those without, and reasons gone stale', () => {
    const all = ['.a', '.b', '.c', '.d'];
    const result = sortUndrawn(all, ['.a', '.b'], {
      '.a': 'Only NuGet has one.',
      '.c': 'Was never drawn, but a scenario draws it now.',
      '.gone': 'Names a rule the stylesheet no longer has.',
    });

    assert.deepEqual(result.explained, [['.a', 'Only NuGet has one.']]);
    assert.deepEqual(result.unexplained, ['.b']);
    assert.deepEqual(result.stale, ['.c', '.gone']);
  });

  it('reads selectors as the browser serialises them, through comments, lists and at-rules', () => {
    const css = `
      /* .not-a-rule { color: red } */
      .a,
      .b   .c { color: red }
      input[type='checkbox']:checked::before { content: '' }
      @container (max-width: 260px) { .d { color: red } }
      @keyframes spin { from { color: red } 50%, to { color: blue } }
    `;

    assert.deepEqual(selectorsOf(css), [
      '.a',
      '.b .c',
      'input[type="checkbox"]:checked::before',
      '.d',
    ]);
  });

  it('splits a selector list only between selectors, not inside :not(…) or brackets', () => {
    assert.deepEqual(
      selectorsOf('button:not(.tab, .row-main):focus-visible, a[title="x,y"] { color: red }'),
      ['button:not(.tab, .row-main):focus-visible', 'a[title="x,y"]'],
    );
  });

  it('keeps every reason a fixture gives tied to a rule the shared stylesheet still has', () => {
    const selectors = new Set(
      selectorsOf(readFileSync(path.join(root, 'src', 'family', 'media', 'main.css'), 'utf8')),
    );

    for (const manager of [
      'cargo',
      'composer',
      'dart',
      'go',
      'javascript',
      'maven',
      'nuget',
      'python',
    ]) {
      const fixture = requireFixture(
        path.join(root, 'scripts', 'contrast', 'fixtures', `${manager}.cjs`),
      ) as Fixture;

      for (const [selector, reason] of Object.entries(fixture.notDrawn ?? {})) {
        assert.ok(selectors.has(selector), `${manager}: "${selector}" is not a rule of main.css`);
        assert.ok(reason.length > 20, `${manager}: "${selector}" needs a reason that says why`);
      }
    }
  });
});
