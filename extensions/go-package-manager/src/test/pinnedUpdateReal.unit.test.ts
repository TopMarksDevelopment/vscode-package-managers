import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { findOnPath, isExecutableFile } from '../../../../src/family/extension/executable';
import { findPinnedUpdate } from '../extension/updates';
import { compareVersions } from '../extension/versions';
import { writeFolderProxy } from './support/folderProxy';
import { goVersion, ScratchGo } from './support/realGo';

const GO = findOnPath('go', {
  workspaceFolders: [],
  environment: process.env,
  isFile: isExecutableFile,
  platform: process.platform,
  windowsExtensions: ['.exe'],
});

interface Case {
  readonly baseline: string;
  /** Each release and when its `.info` says it was made. */
  readonly releases: Readonly<Record<string, string>>;
  readonly why: string;
}

const RELEASES = {
  'v1.0.0': '2023-06-01T00:00:00Z',
  'v1.1.0': '2023-06-20T00:00:00Z',
  'v1.2.0': '2023-07-01T00:00:00Z',
};

/**
 * Situations a requirement pinned to a commit can be in. `findPinnedUpdate` is built on what Go
 * answered to these (Go 1.24.7, 2026-11-03); this asks the Go on this machine, so that a Go that
 * changes its mind fails here, not in a user's view.
 */
const CASES: readonly Case[] = [
  {
    baseline: 'v1.0.1-0.20230615000000-abcdef123456',
    releases: RELEASES,
    why: 'a commit after the first release and before the highest',
  },
  {
    baseline: 'v1.0.1-0.20230630235959-abcdef123456',
    releases: RELEASES,
    why: 'a commit one second before the highest release',
  },
  {
    baseline: 'v1.0.1-0.20230701000000-abcdef123456',
    releases: RELEASES,
    why: 'a commit at the very second of the highest release',
  },
  {
    baseline: 'v1.0.1-0.20230701000001-abcdef123456',
    releases: RELEASES,
    why: 'a commit one second after the highest release',
  },
  {
    baseline: 'v1.0.1-0.20230625000000-abcdef123456',
    releases: { ...RELEASES, 'v1.2.0': '2022-01-01T00:00:00Z' },
    why: 'a highest release older than the commit, with a lower release newer than it',
  },
  {
    baseline: 'v1.2.1-0.20230101000000-abcdef123456',
    releases: RELEASES,
    why: 'a commit after the highest release, so that release is lower by version',
  },
  {
    baseline: 'v0.0.0-20230101000000-abcdef123456',
    releases: RELEASES,
    why: 'a commit before any release was tagged',
  },
  {
    baseline: 'v1.2.0-beta.0.20230101000000-abcdef123456',
    releases: RELEASES,
    why: 'a commit after a pre-release of the highest release',
  },
  {
    baseline: 'v1.0.1-0.20230101000000-abcdef123456',
    releases: { ...RELEASES, 'v1.3.0-rc.1': '2023-08-01T00:00:00Z' },
    why: 'a pre-release that is newer than every release, which is not taken',
  },
];

describe('findPinnedUpdate, against the Go on this machine', function () {
  this.timeout(120_000);

  let available = false;
  let proxyRoot: string;
  let scratch: ScratchGo;

  before(async () => {
    available = GO !== undefined && (await goVersion()) !== undefined;
  });

  beforeEach(function () {
    if (!available) {
      this.skip();
    }
  });

  afterEach(() => {
    scratch?.dispose();

    if (proxyRoot) {
      rmSync(proxyRoot, { force: true, recursive: true });
    }
  });

  for (const { baseline, releases, why } of CASES) {
    it(`gives the update Go gives for ${why}`, async () => {
      proxyRoot = mkdtempSync(path.join(tmpdir(), 'go-pinned-'));

      const everyVersion = [...Object.keys(releases), baseline];
      const url = writeFolderProxy(proxyRoot, [
        {
          path: 'example.test/alpha',
          versions: Object.fromEntries(
            everyVersion.map((version) => [
              version,
              { go: '1.21', ...(releases[version] ? { time: releases[version] } : {}) },
            ]),
          ),
        },
      ]);

      // A proxy's `list` holds releases and never a pseudo-version.
      writeFileSync(
        path.join(proxyRoot, 'example.test', 'alpha', '@v', 'list'),
        `${Object.keys(releases).join('\n')}\n`,
      );
      scratch = new ScratchGo(url);

      const folder = scratch.project('app', {
        'go.mod': `module example.test/app\n\ngo 1.21\n\nrequire example.test/alpha ${baseline}\n`,
      });
      const asked = await scratch.go(folder, [
        'list',
        '-mod=mod',
        '-m',
        '-u',
        '-json',
        'example.test/alpha',
      ]);
      const parsed = JSON.parse(asked.output.slice(asked.output.indexOf('{'))) as {
        Update?: { Version?: string };
      };
      const answer = findPinnedUpdate({
        baseline,
        goLines: new Map(),
        includePrerelease: false,
        releaseTimes: new Map(Object.entries(releases)),
        retractions: [],
        versions: Object.keys(releases).sort((left, right) => compareVersions(right, left)),
      });

      assert.notEqual(answer.kind, 'unknown', why);
      assert.equal(
        answer.kind === 'update' ? answer.update.version : undefined,
        parsed.Update?.Version,
        `${why}: ${baseline}`,
      );
    });
  }
});
