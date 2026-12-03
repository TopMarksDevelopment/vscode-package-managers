import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { readMetadata } from '../extension/repositoryMetadata';
import { findUpdate, versionGap } from '../extension/updates';

const CAPTURES = path.join(__dirname, 'fixtures', 'maven', 'central-metadata');

function captured(file: string, group: string, artifact: string): readonly string[] {
  const read = readMetadata(readFileSync(path.join(CAPTURES, file), 'utf8'), group, artifact);
  assert.ok(read.ok);
  return read.listing.versions;
}

const GUAVA = captured('guava.body', 'com.google.guava', 'guava');
const LANG = captured('commons-lang3.body', 'org.apache.commons', 'commons-lang3');

describe('findUpdate', () => {
  it('offers the highest version Central lists above the baseline (commons-lang3, captured)', () => {
    assert.equal(
      findUpdate({ baseline: '3.12.0', includePrerelease: false, versions: LANG }),
      '3.22.0',
    );
  });

  it('offers nothing at the highest version, or above it', () => {
    assert.equal(
      findUpdate({ baseline: '3.22.0', includePrerelease: false, versions: LANG }),
      undefined,
    );
    assert.equal(
      findUpdate({ baseline: '4.0', includePrerelease: false, versions: LANG }),
      undefined,
    );
  });

  it('keeps to a flavour: a -jre version is offered the newest -jre, never -android (Guava, captured)', () => {
    assert.equal(
      findUpdate({ baseline: '31.1-jre', includePrerelease: false, versions: GUAVA }),
      '33.8.0-jre',
    );
    assert.equal(
      findUpdate({ baseline: '31.1-android', includePrerelease: false, versions: GUAVA }),
      '33.8.0-android',
    );
  });

  it('offers a version with no flavour nothing that has one', () => {
    assert.equal(
      findUpdate({
        baseline: '1.0',
        includePrerelease: false,
        versions: ['1.0', '1.1-jre', '1.1'],
      }),
      '1.1',
    );
    assert.equal(
      findUpdate({ baseline: '1.0', includePrerelease: false, versions: ['1.0', '1.1-jre'] }),
      undefined,
    );
  });

  it('does not offer a pre-release unless asked for, or the baseline is one', () => {
    const versions = ['1.0', '1.1-M1', '1.1-RC1', '2.0-beta1'];

    assert.equal(findUpdate({ baseline: '1.0', includePrerelease: false, versions }), undefined);
    assert.equal(findUpdate({ baseline: '1.0', includePrerelease: true, versions }), '2.0-beta1');
    assert.equal(
      findUpdate({ baseline: '1.1-M1', includePrerelease: false, versions }),
      '2.0-beta1',
    );
  });

  it('treats 1.0 and 1.0.0 as one version: neither is an update of the other', () => {
    assert.equal(
      findUpdate({ baseline: '1.0', includePrerelease: false, versions: ['1.0', '1.0.0'] }),
      undefined,
    );
    assert.equal(
      findUpdate({ baseline: '1.0.0.RELEASE', includePrerelease: false, versions: ['1.0'] }),
      undefined,
    );
  });

  it('offers a service pack and a release over its milestone', () => {
    assert.equal(
      findUpdate({ baseline: '1.0', includePrerelease: false, versions: ['1.0', '1.0-sp1'] }),
      '1.0-sp1',
    );
    assert.equal(
      findUpdate({
        baseline: '5.10.0-M1',
        includePrerelease: false,
        versions: ['5.10.0-M1', '5.10.0'],
      }),
      '5.10.0',
    );
  });

  it('never offers a snapshot', () => {
    assert.equal(
      findUpdate({ baseline: '1.0', includePrerelease: true, versions: ['1.0', '1.1-SNAPSHOT'] }),
      undefined,
    );
  });
});

describe('versionGap', () => {
  it('says why a version is not looked up, and nothing for one that is', () => {
    assert.match(versionGap(undefined) ?? '', /not worked out/u);
    assert.match(versionGap('[1.0,2.0)') ?? '', /range/u);
    assert.match(versionGap('1.0-SNAPSHOT') ?? '', /snapshot/u);
    assert.equal(versionGap('1.0'), undefined);
  });
});
