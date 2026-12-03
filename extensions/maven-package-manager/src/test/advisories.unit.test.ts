import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { HttpClient } from '../../../../src/family/extension/http';
import { assertFast } from '../../../../src/family/test/support/timing';
import { affects, assess, parseAdvisory } from '../extension/advisories';
import { Osv } from '../extension/osv';

const CAPTURED = path.join(__dirname, 'fixtures', 'maven', 'osv');
const captured = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(CAPTURED, name), 'utf8')) as unknown;

const LOG4J = 'org.apache.logging.log4j:log4j-core';
const LANG = 'org.apache.commons:commons-lang3';

const read = (name: string, id: string) => {
  const advisory = parseAdvisory(captured(name), id);
  assert.ok(advisory, id);
  return advisory;
};

describe('the captured records of Maven advisories', () => {
  it('reads Log4Shell: critical, its link, and ranges in Maven’s order', () => {
    const advisory = read('vuln-GHSA-jfh8-c2jp-5v3q.json', 'GHSA-jfh8-c2jp-5v3q');

    assert.equal(advisory.severity, 'critical');
    assert.equal(advisory.title, 'Remote code injection in Log4j');
    assert.ok(advisory.url?.startsWith('https://'));
    assert.ok(advisory.aliases.includes('CVE-2021-44228'));
  });

  it('says which versions of log4j-core it covers, by Maven’s order', () => {
    const advisory = read('vuln-GHSA-jfh8-c2jp-5v3q.json', 'GHSA-jfh8-c2jp-5v3q');

    for (const [version, verdict] of [
      ['2.14.1', 'yes'],
      ['2.13.0', 'yes'],
      ['2.12.2', 'no'], // fixed in that range's series, and below 2.13.0's range
      ['2.15.0', 'no'],
      ['2.0-beta9', 'yes'],
      ['2.0-beta8', 'no'],
      ['2.0', 'yes'],
      ['2.3.1', 'no'],
      ['2.4', 'yes'],
      ['2.12.1', 'yes'],
      ['2.17.1', 'no'],
      ['1.0', 'no'],
    ] as const) {
      assert.equal(affects(advisory, LOG4J, version), verdict, version);
    }
  });

  it('does not say a version of a package the record does not name is affected, nor that it is not', () => {
    const advisory = read('vuln-GHSA-jfh8-c2jp-5v3q.json', 'GHSA-jfh8-c2jp-5v3q');

    assert.equal(affects(advisory, 'org.example:unrelated', '2.14.1'), 'unknown');
  });

  it('reads the commons-lang3 record, and its `last_affected` for the other package', () => {
    const advisory = read('vuln-GHSA-j288-q9x7-2f5v.json', 'GHSA-j288-q9x7-2f5v');

    assert.equal(advisory.severity, 'moderate');
    assert.equal(affects(advisory, LANG, '3.12.0'), 'yes');
    assert.equal(affects(advisory, LANG, '3.0'), 'yes');
    assert.equal(affects(advisory, LANG, '3.18.0'), 'no');
    assert.equal(affects(advisory, LANG, '2.6'), 'no');
    assert.equal(affects(advisory, 'commons-lang:commons-lang', '2.6'), 'yes');
    assert.equal(affects(advisory, 'commons-lang:commons-lang', '2.7'), 'no');
  });

  it('assesses a version against a record rather than trusting that OSV sent only what applies', () => {
    const lang = read('vuln-GHSA-j288-q9x7-2f5v.json', 'GHSA-j288-q9x7-2f5v');

    assert.equal(assess([lang], LANG, '3.12.0').affecting.length, 1);
    assert.equal(assess([lang], LANG, '3.18.0').affecting.length, 0);
  });

  it('refuses a record that is another’s id', () => {
    assert.equal(
      parseAdvisory(captured('vuln-GHSA-j288-q9x7-2f5v.json'), 'GHSA-aaaa-bbbb-cccc'),
      undefined,
    );
  });

  it('reads a record of a thousand ranges in a bounded time', () => {
    const hostile = {
      affected: [
        {
          package: { ecosystem: 'Maven', name: LANG },
          ranges: Array.from({ length: 1000 }, () => ({
            events: [{ introduced: '1-'.repeat(95) + '1' }, { fixed: '9-'.repeat(95) + '9' }],
            type: 'ECOSYSTEM',
          })),
        },
      ],
      id: 'GHSA-aaaa-bbbb-cccc',
      summary: 'x',
    };
    const advisory = parseAdvisory(hostile, 'GHSA-aaaa-bbbb-cccc');

    assertFast(
      'a thousand ranges',
      () => {
        if (advisory) {
          affects(advisory, LANG, '5-'.repeat(95) + '5');
        }
      },
      1000,
    );
  });
});

describe('Osv against the captured answers', () => {
  it('asks the Maven ecosystem by name and version, and reads the ids it names', async () => {
    const calls: { body: unknown; url: string }[] = [];
    const http: HttpClient = (url, options) => {
      calls.push({
        body: options?.body === undefined ? undefined : (JSON.parse(options.body) as unknown),
        url,
      });

      return Promise.resolve({
        json: () =>
          Promise.resolve(captured('querybatch-log4j-core-2.14.1-and-commons-lang3-3.12.0.json')),
        status: 200,
      });
    };
    const answers = await new Osv(http).query([
      { name: LOG4J, version: '2.14.1' },
      { name: LANG, version: '3.12.0' },
    ]);

    assert.deepEqual(calls, [
      {
        body: {
          queries: [
            { package: { ecosystem: 'Maven', name: LOG4J }, version: '2.14.1' },
            { package: { ecosystem: 'Maven', name: LANG }, version: '3.12.0' },
          ],
        },
        url: 'https://api.osv.dev/v1/querybatch',
      },
    ]);
    assert.equal(
      'ids' in (answers[0] ?? {}) ? (answers[0] as { ids: string[] }).ids.length : -1,
      8,
    );
    assert.deepEqual(answers[1], { ids: ['GHSA-j288-q9x7-2f5v'] });
  });
});
