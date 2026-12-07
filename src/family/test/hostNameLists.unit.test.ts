import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { namesInBrief } from '../text';

/*
 * A message the extension host shows (a notification, a confirmation, a report) has no "Show all",
 * so a long list of names is folded to the first few and how many more, by the one helper the view
 * uses too. A copy of the folding drifts: one said "; and 2 more", another kept three names.
 */

const ROOT = path.resolve(__dirname, '../../..');

/** Every non-test TypeScript file under the folder, recursively. */
function sources(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.includes('.test.'),
    )
    .map((entry) => path.join(entry.parentPath, entry.name));
}

describe('names in the extension host', () => {
  it('folds a long list to the first few and how many more, with the separator asked for', () => {
    const names = Array.from({ length: 9 }, (_, index) => `p${String(index + 1)}`);

    assert.equal(namesInBrief(names), 'p1, p2, p3, p4, p5 and 4 more');
    assert.equal(namesInBrief(names, '; ', 6), 'p1; p2; p3; p4; p5; p6 and 3 more');
    assert.equal(namesInBrief(names.slice(0, 5)), 'p1, p2, p3, p4, p5');
    assert.equal(namesInBrief([]), '');
  });

  it('has no copy of the folding: every "and N more" comes from namesInBrief', () => {
    const hosts = [
      path.join(ROOT, 'src/family/extension'),
      ...readdirSync(path.join(ROOT, 'extensions')).map((name) =>
        path.join(ROOT, 'extensions', name, 'src/extension'),
      ),
    ].filter((folder) => {
      try {
        return readdirSync(folder).length > 0;
      } catch {
        return false;
      }
    });
    const copies = hosts.flatMap(sources).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, index) =>
          // "… and ${n} more`" or "'more')": a count of the names left out, built by hand.
          /\} more`|'more'\)/u.test(line)
            ? [`${path.relative(ROOT, file)}:${String(index + 1)}: ${line.trim()}`]
            : [],
        ),
    );

    assert.ok(hosts.length > 8, `looked in ${String(hosts.length)} folders`);
    assert.deepEqual(copies, []);
  });
});
