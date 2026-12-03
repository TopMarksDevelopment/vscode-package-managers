import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { parseListing } from '../extension/repository';
import type { Release } from '../extension/updates';
import {
  findUpdate,
  flutterAllowsVersion,
  sdkAllows,
  sdkAllowsVersion,
} from '../extension/updates';

const release = (version: string, extra: Partial<Release> = {}): Release => ({
  retracted: false,
  version,
  ...extra,
});
const captured = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'pubdev', name), 'utf8'));

describe('the update within the constraint, and past it', () => {
  const releases = ['1.0.0', '1.1.0', '1.2.0', '2.0.0', '2.1.0'].map((version) => release(version));

  it('moves the lock to the highest version the constraint allows when that is the highest of all', () => {
    assert.deepEqual(
      findUpdate({
        baseline: '1.0.0',
        constraint: '^1.0.0',
        environment: {},
        releases: releases.slice(0, 3),
      }),
      {
        route: 'within',
        version: '1.2.0',
      },
    );
    assert.deepEqual(
      findUpdate({ baseline: '1.0.0', constraint: 'any', environment: {}, releases }),
      {
        route: 'within',
        version: '2.1.0',
      },
    );
  });

  it('offers a new constraint, ^ the highest, when something newer is outside the constraint', () => {
    const answer = findUpdate({
      baseline: '1.0.0',
      constraint: '^1.0.0',
      environment: {},
      releases,
    });

    assert.equal(answer?.route, 'past');
    assert.equal(answer.version, '2.1.0');
    assert.equal(answer.lockVersion, '1.2.0');
    assert.match(
      answer.note ?? '',
      /2\.1\.0 is outside \^1\.0\.0: this changes the constraint to \^2\.1\.0/u,
    );
    assert.match(answer.note ?? '', /lock can still move to 1\.2\.0/u);
  });

  it('has no lock version when the constraint leaves nothing newer than the lock', () => {
    const answer = findUpdate({
      baseline: '1.2.0',
      constraint: '^1.0.0',
      environment: {},
      releases,
    });

    assert.equal(answer?.route, 'past');
    assert.equal(answer.lockVersion, undefined);
  });

  it('treats a constraint with no text as any, and one it cannot read as unknown', () => {
    assert.equal(findUpdate({ baseline: '1.0.0', environment: {}, releases })?.route, 'within');

    const unknown = findUpdate({ baseline: '1.0.0', constraint: '^^1', environment: {}, releases });

    assert.equal(unknown?.route, 'unknown');
    assert.equal(unknown.version, '2.1.0');
  });

  it('says nothing for a lock that is the newest, or whose version is not one', () => {
    assert.equal(
      findUpdate({ baseline: '2.1.0', constraint: '^2.0.0', environment: {}, releases }),
      undefined,
    );
    assert.equal(
      findUpdate({ baseline: 'one', constraint: '^1.0.0', environment: {}, releases }),
      undefined,
    );
  });

  it('puts a build after the version without one, as pub_semver does', () => {
    const answer = findUpdate({
      baseline: '0.11.3',
      constraint: '^0.11.0',
      environment: {},
      releases: ['0.11.3', '0.11.3+1', '0.11.3+17'].map((version) => release(version)),
    });

    assert.equal(answer?.version, '0.11.3+17');
  });
});

describe('what is never offered', () => {
  it('is a retracted version, even the highest', () => {
    const answer = findUpdate({
      baseline: '1.0.0',
      constraint: '^1.0.0',
      environment: {},
      releases: [release('1.0.0'), release('1.1.0'), release('1.2.0', { retracted: true })],
    });

    assert.equal(answer?.version, '1.1.0');
  });

  it('is a pre-release, unless asked for or the lock is one', () => {
    const releases = [release('1.0.0'), release('1.1.0'), release('2.0.0-beta.1')];

    assert.equal(
      findUpdate({ baseline: '1.0.0', constraint: 'any', environment: {}, releases })?.version,
      '1.1.0',
    );
    assert.equal(
      findUpdate({
        baseline: '1.0.0',
        constraint: 'any',
        environment: {},
        includePrerelease: true,
        releases,
      })?.version,
      '2.0.0-beta.1',
    );
    assert.equal(
      findUpdate({ baseline: '2.0.0-alpha.1', constraint: 'any', environment: {}, releases })
        ?.version,
      '2.0.0-beta.1',
    );
  });

  it('is a version a constraint such as <2.0.0 would not allow a pre-release of', () => {
    const answer = findUpdate({
      baseline: '1.0.0',
      constraint: '>=1.0.0 <2.0.0',
      environment: {},
      includePrerelease: true,
      releases: [release('1.0.0'), release('2.0.0-dev.1')],
    });

    assert.equal(answer?.route, 'past');
    assert.equal(answer.lockVersion, undefined);
  });

  it('is a version whose Dart is newer than the one the project declares, with the reason', () => {
    const answer = findUpdate({
      baseline: '1.0.0',
      constraint: '^1.0.0',
      environment: { sdk: '^3.4.0' },
      releases: [
        release('1.0.0', { sdk: '^3.0.0' }),
        release('1.1.0', { sdk: '^3.4.0' }),
        release('1.2.0', { sdk: '^3.6.0' }),
      ],
    });

    assert.equal(answer?.version, '1.1.0');
    assert.match(
      answer.heldBack ?? '',
      /1\.2\.0 needs Dart \^3\.6\.0, and this project declares \^3\.4\.0/u,
    );
  });

  it('says the newer version is held back even when nothing else is offered', () => {
    const answer = findUpdate({
      baseline: '1.0.0',
      constraint: '^1.0.0',
      environment: { sdk: '^3.4.0' },
      releases: [release('1.0.0'), release('1.1.0', { sdk: '^3.6.0' })],
    });

    assert.equal(answer?.version, undefined);
    assert.match(answer?.heldBack ?? '', /1\.1\.0 needs Dart/u);
  });

  it('is a version whose Flutter is newer than the one the project declares', () => {
    const answer = findUpdate({
      baseline: '1.0.0',
      constraint: 'any',
      environment: { flutter: '>=3.22.0', sdk: '^3.4.0' },
      releases: [release('1.0.0'), release('1.1.0', { flutter: '>=3.24.0' })],
    });

    assert.equal(answer?.version, undefined);
    assert.match(
      answer?.heldBack ?? '',
      /1\.1\.0 needs Flutter >=3\.24\.0, and this project declares >=3\.22\.0/u,
    );
  });

  it('holds nothing back when the project declares no Dart, or the version’s text cannot be read', () => {
    const releases = [
      release('1.0.0'),
      release('1.1.0', { sdk: '^9.0.0' }),
      release('1.2.0', { sdk: 'nonsense' }),
    ];

    assert.equal(
      findUpdate({ baseline: '1.0.0', constraint: 'any', environment: {}, releases })?.version,
      '1.2.0',
    );
    assert.equal(
      findUpdate({
        baseline: '1.0.0',
        constraint: 'any',
        environment: { sdk: 'also nonsense' },
        releases,
      })?.version,
      '1.2.0',
    );
  });
});

describe('the hold-back by the SDK that runs the change (phase 3)', () => {
  const releases = [
    release('1.0.0', { sdk: '^3.0.0' }),
    release('1.1.0', { sdk: '^3.10.0' }),
    release('1.2.0', { sdk: '^3.20.0' }),
  ];

  it('uses the installed Dart, not the declared lower bound, once it is known', () => {
    const answer = findUpdate({
      baseline: '1.0.0',
      constraint: '^1.0.0',
      environment: { sdk: '^3.6.0' },
      installed: { dart: '3.14.1' },
      releases,
    });

    assert.equal(answer?.version, '1.1.0');
    assert.match(
      answer?.heldBack ?? '',
      /1\.2\.0 needs Dart \^3\.20\.0, and the Dart that runs this project's changes is 3\.14\.1/u,
    );
  });

  it('still uses the declaration while the installed Dart is not known', () => {
    const answer = findUpdate({
      baseline: '1.0.0',
      constraint: '^1.0.0',
      environment: { sdk: '^3.6.0' },
      releases,
    });

    assert.equal(answer?.version, undefined);
    assert.match(answer?.heldBack ?? '', /this project declares \^3\.6\.0/u);
  });

  it('uses the installed Flutter, whose upper bound in a dependency pub ignores', () => {
    const answer = findUpdate({
      baseline: '1.0.0',
      constraint: 'any',
      environment: { flutter: '>=3.0.0' },
      installed: { dart: '3.14.0', flutter: '3.50.0' },
      releases: [
        release('1.0.0'),
        release('1.1.0', { flutter: '>=1.0.0 <2.0.0' }),
        release('1.2.0', { flutter: '>=3.60.0' }),
      ],
    });

    assert.equal(answer?.version, '1.1.0');
    assert.match(answer?.heldBack ?? '', /Flutter >=3\.60\.0, and the Flutter that runs/u);
  });

  it('reads constraints against one version as pub does', () => {
    assert.equal(sdkAllowsVersion('>=2.12.0 <3.0.0', '3.14.1'), true);
    assert.equal(sdkAllowsVersion('>=2.10.0 <3.0.0', '3.14.1'), false);
    assert.equal(sdkAllowsVersion('^3.20.0', '3.14.1'), false);
    assert.equal(sdkAllowsVersion('???', '3.14.1'), undefined);
    assert.equal(flutterAllowsVersion('>=1.0.0 <2.0.0', '3.50.0'), true);
    assert.equal(flutterAllowsVersion('>=1.0.0 <2.0.0', '0.9.0'), false);
  });
});

describe('the Dart a version needs, as pub reads it (read in pubspec.dart)', () => {
  it('lets a null-safe <3.0.0 package run on Dart 3', () => {
    assert.equal(sdkAllows('>=2.12.0 <3.0.0', '^3.4.0'), true);
    assert.equal(sdkAllows('^2.19.0', '^3.4.0'), true);
    assert.equal(sdkAllows('>=2.12.0-0 <3.0.0', '^3.4.0'), true);
  });

  it('does not let one from before null safety, or one with no upper bound under 2.0.0, run on it', () => {
    assert.equal(sdkAllows('>=2.0.0 <3.0.0', '^3.4.0'), false);
    assert.equal(sdkAllows('>=1.0.0', '^3.4.0'), false);
  });

  it('compares the lower bound of the project with what the version allows', () => {
    assert.equal(sdkAllows('^3.4.0', '^3.4.0'), true);
    assert.equal(sdkAllows('>=3.0.0 <4.0.0', '^3.4.0'), true);
    assert.equal(sdkAllows('^3.6.0', '^3.4.0'), false);
    assert.equal(sdkAllows('>3.4.0', '^3.4.0'), false);
    assert.equal(sdkAllows('<3.4.0', '^3.4.0'), false);
  });

  it('knows nothing of a project that sets no lower bound, or a text it cannot read', () => {
    assert.equal(sdkAllows('^3.6.0', 'any'), undefined);
    assert.equal(sdkAllows('^3.6.0', '<4.0.0'), undefined);
    assert.equal(sdkAllows('^3.6.0', '???'), undefined);
    assert.equal(sdkAllows('???', '^3.4.0'), undefined);
  });
});

describe('the captured listings', () => {
  it('never offers a retracted dio, and keeps the lock inside the constraint on 5.4.3+1, a build that sorts after 5.4.3', () => {
    const listing = parseListing(captured('listing-dio.json'), 'dio');
    const answer = findUpdate({
      baseline: '5.4.1',
      constraint: '>=5.4.1 <5.4.4',
      environment: {},
      releases: listing.versions,
    });

    assert.equal(answer?.route, 'past');
    assert.equal(answer.version, listing.latest);
    assert.equal(answer.lockVersion, '5.4.3+1');

    const within = findUpdate({
      baseline: '5.4.1',
      constraint: '>=5.4.1 <5.8.1',
      environment: {},
      releases: listing.versions.filter((entry) => entry.version !== listing.latest),
    });

    assert.notEqual(within?.version, '5.8.0');
    assert.notEqual(within?.lockVersion, '5.4.2');
  });

  it('moves http 0.13.0 to 0.13.6 inside ^0.13.0 and to the newest outside it', () => {
    const listing = parseListing(captured('listing-http.json'), 'http');
    const answer = findUpdate({
      baseline: '0.13.0',
      constraint: '^0.13.0',
      environment: { sdk: '^3.4.0' },
      releases: listing.versions,
    });

    assert.equal(answer?.route, 'past');
    assert.equal(answer.version, '1.6.0');
    assert.equal(answer.lockVersion, '0.13.6');
  });
});
