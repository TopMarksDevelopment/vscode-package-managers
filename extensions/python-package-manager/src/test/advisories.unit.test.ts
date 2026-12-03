import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { json, serve } from '../../../../src/family/test/support/localServer';
import type { Advisory } from '../extension/advisories';
import { affects, assess, parseAdvisory } from '../extension/advisories';
import { Osv } from '../extension/osv';
import {
  GHSA_AAAA_BBBB_CCCC,
  PYSEC_2099_1,
  PYSEC_2099_2,
  QUERYBATCH,
} from './support/syntheticOsv';

/** Synthetic: written to OSV's schema, so that one small set shows every rule. */
const SYNTHETIC: Readonly<Record<string, unknown>> = {
  'GHSA-aaaa-bbbb-cccc': GHSA_AAAA_BBBB_CCCC,
  'PYSEC-2099-1': PYSEC_2099_1,
  'PYSEC-2099-2': PYSEC_2099_2,
  querybatch: QUERYBATCH,
};
const fixture = (name: string): unknown => SYNTHETIC[name];
/** What OSV sent, saved as it arrived (see the README beside the files). */
const captured = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'osv', `${name}.json`), 'utf8'));
const record = (id: string): Advisory => {
  const advisory = parseAdvisory(fixture(id), id);

  assert.ok(advisory, id);
  return advisory;
};

describe('an OSV record of the PyPI ecosystem (synthetic)', () => {
  it('is read with its severity, its own page, its CVE and what it is also known by', () => {
    const advisory = record('GHSA-aaaa-bbbb-cccc');

    assert.equal(advisory.severity, 'high');
    assert.equal(advisory.title, 'sample-project reads a file it should not');
    assert.equal(advisory.url, 'https://example.test/advisories/GHSA-aaaa-bbbb-cccc');
    assert.equal(advisory.cve, 'CVE-2099-0001');
    assert.deepEqual(advisory.aliases, ['CVE-2099-0001', 'PYSEC-2099-1']);
  });

  it('reads an ECOSYSTEM range in PEP 440’s order, from the first version to the fix', () => {
    const advisory = record('GHSA-aaaa-bbbb-cccc');

    for (const version of ['0.0.1', '1.0.0', '1.9.9', '2.0.0rc1', '2.0.0.dev1', '1.3.0.post1']) {
      assert.equal(affects(advisory, 'sample-project', version), 'yes', version);
    }

    for (const version of ['2.0.0', '2.0', '2.0.0.post1', '2.1.0rc1', '3.0.0', '1!0.1']) {
      assert.equal(affects(advisory, 'sample-project', version), 'no', version);
    }
  });

  it('compares a package’s name normalised, and says nothing of another package', () => {
    const advisory = record('GHSA-aaaa-bbbb-cccc');

    assert.equal(affects(advisory, 'Sample_Project', '1.0.0'), 'yes');
    assert.equal(affects(advisory, 'SAMPLE.PROJECT', '1.0.0'), 'yes');
    assert.equal(affects(advisory, 'other-project', '1.0.0'), 'unknown');
    assert.equal(affects(record('PYSEC-2099-2'), 'sample-project', '1.2.0'), 'yes');
  });

  it('does not clear a version on a range of commits it cannot read', () => {
    const commits = record('PYSEC-2099-2');

    assert.equal(affects(commits, 'sample-project', '1.2.0'), 'yes');
    assert.equal(affects(commits, 'sample-project', '1.3.0'), 'unknown');
    assert.equal(affects(record('PYSEC-2099-1'), 'sample-project', '2.0.0'), 'unknown');
  });

  it('says it cannot tell for a version that is not one', () => {
    assert.equal(affects(record('GHSA-aaaa-bbbb-cccc'), 'sample-project', 'latest'), 'unknown');
  });

  it('joins the records of one vulnerability into one finding, named by GitHub’s', () => {
    const { affecting, unreadable } = assess(
      [record('PYSEC-2099-1'), record('GHSA-aaaa-bbbb-cccc'), record('PYSEC-2099-2')],
      'sample-project',
      '1.2.0',
    );

    assert.deepEqual(
      affecting.map((finding) => [finding.id, finding.severity, finding.aliases]),
      [
        ['GHSA-aaaa-bbbb-cccc', 'high', ['CVE-2099-0001', 'PYSEC-2099-1']],
        ['PYSEC-2099-2', 'unknown', []],
      ],
    );
    assert.deepEqual(unreadable, []);
  });

  it('names what it could not check, and never calls the version clear of it', () => {
    const { affecting, unreadable } = assess(
      [record('GHSA-aaaa-bbbb-cccc'), record('PYSEC-2099-1'), record('PYSEC-2099-2')],
      'sample-project',
      '2.0.0',
    );

    assert.deepEqual(affecting, []);
    // The GitHub record clears 2.0.0, but its PyPA twin has a commit range that could not be read.
    assert.deepEqual(unreadable, ['GHSA-aaaa-bbbb-cccc', 'PYSEC-2099-2']);
  });
});

describe('a hostile OSV record', () => {
  it('is not a record of another ecosystem, another id, or no id at all', () => {
    const other = { ...(fixture('GHSA-aaaa-bbbb-cccc') as object), id: 'GHSA-zzzz-zzzz-zzzz' };

    assert.equal(parseAdvisory(other, 'GHSA-aaaa-bbbb-cccc'), undefined);
    assert.equal(parseAdvisory(null, 'GHSA-aaaa-bbbb-cccc'), undefined);
    assert.equal(parseAdvisory({ id: '../../etc' }, '../../etc'), undefined);

    const npm = parseAdvisory(
      {
        affected: [
          {
            package: { ecosystem: 'npm', name: 'sample-project' },
            ranges: [{ events: [{ introduced: '0' }], type: 'ECOSYSTEM' }],
          },
          {
            package: { ecosystem: 'PyPI', name: 'x'.repeat(300) },
            ranges: [{ events: [{ introduced: '0' }], type: 'ECOSYSTEM' }],
          },
        ],
        id: 'GHSA-aaaa-bbbb-cccc',
      },
      'GHSA-aaaa-bbbb-cccc',
    );

    assert.equal(npm && affects(npm, 'sample-project', '1.0.0'), 'unknown');
  });

  it('keeps only an http or https link, cuts a long title and reads a bad version as unreadable', () => {
    const advisory = parseAdvisory(
      {
        affected: [
          {
            package: { ecosystem: 'PyPI', name: 'a' },
            ranges: [
              { events: [{ introduced: 'not-a-version' }, { fixed: '2.0' }], type: 'ECOSYSTEM' },
            ],
          },
        ],
        id: 'PYSEC-2099-9',
        references: [
          { type: 'ADVISORY', url: 'javascript:alert(1)' },
          { type: 'WEB', url: 'file:///etc/passwd' },
        ],
        summary: 'x'.repeat(5000),
      },
      'PYSEC-2099-9',
    );

    assert.equal(advisory?.url, undefined);
    assert.equal(advisory?.title.length, 300);
    assert.equal(advisory && affects(advisory, 'a', '1.0'), 'unknown');
  });
});

describe('asking OSV about Python packages, on this machine', () => {
  let server: LocalServer;
  const bodies: unknown[] = [];

  before(async () => {
    server = await serve((request, response) => {
      const chunks: Buffer[] = [];

      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        if (request.method === 'POST' && request.url === '/v1/querybatch') {
          bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          json(response, fixture('querybatch'));
        } else if (request.url === '/v1/vulns/GHSA-aaaa-bbbb-cccc') {
          json(response, fixture('GHSA-aaaa-bbbb-cccc'));
        } else {
          response.writeHead(404).end();
        }
      });
    });
  });

  after(() => server.close());

  it('sends the ecosystem, each name and each version, and nothing else', async () => {
    const osv = new Osv(createFetchHttpClient('top-marks-python-package-manager/test'), {
      base: server.origin,
    });
    const answers = await osv.query([
      { name: 'sample-project', version: '1.2.0' },
      { name: 'other', version: '1!2.0rc1' },
      { name: 'third', version: '0.1' },
    ]);

    assert.deepEqual(bodies, [
      {
        queries: [
          { package: { ecosystem: 'PyPI', name: 'sample-project' }, version: '1.2.0' },
          { package: { ecosystem: 'PyPI', name: 'other' }, version: '1!2.0rc1' },
          { package: { ecosystem: 'PyPI', name: 'third' }, version: '0.1' },
        ],
      },
    ]);
    assert.deepEqual(answers, [
      { ids: ['GHSA-aaaa-bbbb-cccc', 'PYSEC-2099-1'] },
      { ids: [] },
      { incomplete: true },
    ]);
    assert.ok(server.requests.every((request) => request.authorization === undefined));
  });

  it('reads a record by its id, bound to the PyPI ecosystem', async () => {
    const osv = new Osv(createFetchHttpClient('top-marks-python-package-manager/test'), {
      base: server.origin,
    });
    const advisory = await osv.advisory('GHSA-aaaa-bbbb-cccc');

    assert.equal(affects(advisory, 'Sample.Project', '1.0'), 'yes');
    await assert.rejects(osv.advisory('../../etc/passwd'));
  });
});

describe('what OSV itself answers for PyPI packages, as captured', () => {
  const real = (id: string): Advisory => {
    const advisory = parseAdvisory(captured(`vuln-${id}`), id);

    assert.ok(advisory, id);
    return advisory;
  };

  it('reads GitHub’s record: an ECOSYSTEM range, a CVSS vector, GitHub’s word and its aliases', () => {
    const advisory = real('GHSA-j8r2-6x86-q33q');

    assert.equal(advisory.severity, 'moderate');
    assert.equal(advisory.title, 'Unintended leak of Proxy-Authorization header in requests');
    assert.equal(advisory.cve, 'CVE-2023-32681');
    assert.deepEqual(advisory.aliases, ['CVE-2023-32681', 'PYSEC-2023-74']);

    for (const version of ['2.3.0', '2.25.1', '2.30.0', '2.31.0rc1']) {
      assert.equal(affects(advisory, 'requests', version), 'yes', version);
    }

    for (const version of ['2.2.1', '2.31.0', '2.32.0']) {
      assert.equal(affects(advisory, 'Requests', version), 'no', version);
    }
  });

  it('reads PyPA’s record of the same thing: no summary and no severity, a GIT range beside the ECOSYSTEM one', () => {
    const advisory = real('PYSEC-2023-74');

    // No `summary` and no `severity` in the record: the id stands for a title.
    assert.equal(advisory.title, 'PYSEC-2023-74');
    assert.equal(advisory.severity, 'unknown');
    assert.deepEqual(advisory.aliases, ['CVE-2023-32681', 'GHSA-j8r2-6x86-q33q']);
    assert.equal(affects(advisory, 'requests', '2.30.0'), 'yes');
    // Its range of commits cannot be compared with a version, so a version outside the ECOSYSTEM
    // range and the `versions` list is unknown, never clear.
    assert.equal(affects(advisory, 'requests', '2.31.0'), 'unknown');
  });

  it('joins the two into one finding, with GitHub’s title and severity', () => {
    const { affecting, unreadable } = assess(
      [real('PYSEC-2023-74'), real('GHSA-j8r2-6x86-q33q')],
      'requests',
      '2.30.0',
    );

    assert.deepEqual(
      affecting.map((finding) => [finding.id, finding.severity, finding.title, finding.aliases]),
      [
        [
          'GHSA-j8r2-6x86-q33q',
          'moderate',
          'Unintended leak of Proxy-Authorization header in requests',
          ['CVE-2023-32681', 'PYSEC-2023-74'],
        ],
      ],
    );
    assert.deepEqual(unreadable, []);
  });

  it('reads a batch: ids for each question in order, and no further page', async () => {
    const server = await serve((_request, response) => {
      json(response, captured('querybatch-requests-jinja2-urllib3'));
    });

    try {
      const osv = new Osv(createFetchHttpClient('top-marks-python-package-manager/test'), {
        base: server.origin,
      });
      const answers = await osv.query([
        { name: 'requests', version: '2.30.0' },
        { name: 'jinja2', version: '2.4.1' },
        { name: 'urllib3', version: '2.5.0' },
      ]);

      assert.deepEqual(
        answers.map((answer) => ('ids' in answer ? answer.ids.length : answer)),
        [8, 18, 12],
      );
      const [first] = answers;

      assert.ok(first && 'ids' in first && first.ids.includes('PYSEC-2023-74'));
      assert.ok('ids' in first && first.ids.includes('GHSA-j8r2-6x86-q33q'));
    } finally {
      await server.close();
    }
  });
});
