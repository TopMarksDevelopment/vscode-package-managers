/**
 * Writes the fixtures that are Go's own answers, asked offline of a scratch folder (see
 * `realGo.ts`): `fixtures/go/kitchen.json`, Go's reading of `kitchen.go.mod` (`go mod edit -json`),
 * and `fixtures/go/versions.json`, the tags of `versionCases` and the order `go list -m -versions`
 * puts the valid ones in. Run it by hand when Go changes, with
 * `npx tsx extensions/go-package-manager/src/test/support/captureFixtures.ts`; the unit tests read
 * the files, so they need no Go.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { goVersion, ScratchGo } from './realGo';

/** In an order that is not sorted, so the order Go answers in is Go's. */
export const VERSION_CASES: readonly string[] = [
  'v2.0.0+incompatible',
  'v1.0.0-beta',
  '1.0.0',
  'v1.0.0',
  'v1.0.0-beta.11',
  'V1.0.0',
  'v0.0.1',
  'v1.0.0-alpha..1',
  'v1.0.0-rc.1',
  'v1.0.0-',
  'v1',
  'v1.9.9',
  'v1.2.0',
  'v1.2',
  'v1.0.1-0.20240102030405-abcdef123456',
  'v1.0.0-01',
  'v1.0.0-beta.2',
  'v0.0.0-20240102030405-abcdef123456',
  'v01.0.0',
  'v1.0.0-1',
  'v1.0.1',
  'v1.0.0-alpha.1',
  'v1.0.0-0.20240102030405-abcdef123456',
  'v1.0.0-alpha',
  'v0.1.0',
  'v1.0.0-a-b',
  'v1.10.0',
  'v1.0.0-alpha.beta',
  'v1.0.0+build.5',
];

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'go');

async function main(): Promise<void> {
  const version = await goVersion();

  if (!version) {
    throw new Error('There is no Go to ask.');
  }

  const scratch = new ScratchGo();

  try {
    const kitchen = scratch.project('kitchen', {});
    copyFileSync(path.join(FIXTURES, 'kitchen.go.mod'), path.join(kitchen, 'go.mod'));
    const read = await scratch.go(kitchen, ['mod', 'edit', '-json']);

    if (read.code !== 0) {
      throw new Error(`go mod edit -json failed: ${read.output}`);
    }

    writeFileSync(
      path.join(FIXTURES, 'kitchen.json'),
      `${JSON.stringify(JSON.parse(read.output), undefined, 2)}\n`,
    );

    // A proxy is a folder: `<module>/@v/list` and one `.info` and `.mod` per tag.
    const proxy = path.join(scratch.root, 'proxy');
    const base = path.join(proxy, 'example.test', 'vers', '@v');
    mkdirSync(base, { recursive: true });
    writeFileSync(path.join(base, 'list'), `${VERSION_CASES.join('\n')}\n`);

    for (const tag of VERSION_CASES) {
      writeFileSync(path.join(base, `${tag}.info`), JSON.stringify({ Version: tag }));
      writeFileSync(path.join(base, `${tag}.mod`), 'module example.test/vers\n');
    }

    const listing = new ScratchGo(`file://${proxy.replaceAll('\\', '/')}`);
    const project = listing.project('list', {});
    writeFileSync(path.join(project, 'go.mod'), 'module example.test/app\n\ngo 1.21\n');
    const listed = await listing.go(project, ['list', '-m', '-versions', 'example.test/vers']);
    listing.dispose();

    if (listed.code !== 0) {
      throw new Error(`go list -m -versions failed: ${listed.output}`);
    }

    writeFileSync(
      path.join(FIXTURES, 'versions.json'),
      `${JSON.stringify(
        {
          goVersion: version,
          input: VERSION_CASES,
          sorted: listed.output.trim().split(/\s+/u).slice(1),
        },
        undefined,
        2,
      )}\n`,
    );
    process.stdout.write(
      `${version}\n${readFileSync(path.join(FIXTURES, 'versions.json'), 'utf8')}`,
    );
  } finally {
    scratch.dispose();
  }
}

void main();
