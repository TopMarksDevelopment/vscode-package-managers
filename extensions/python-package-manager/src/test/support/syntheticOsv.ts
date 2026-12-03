/**
 * Hand-written OSV answers, to OSV’s schema. Synthetic: the package, the ids and the addresses are
 * invented, so that two records name each other as aliases, one has only a `GIT` range, and a batch
 * has an empty answer and one with a further page. What OSV really sends is in `fixtures/osv/`.
 */
export const QUERYBATCH: unknown = {
  results: [
    {
      vulns: [
        { id: 'GHSA-aaaa-bbbb-cccc', modified: '2099-01-02T00:00:00Z' },
        { id: 'PYSEC-2099-1', modified: '2099-01-02T00:00:00Z' },
      ],
    },
    {},
    {
      vulns: [{ id: 'PYSEC-2099-2', modified: '2099-01-03T00:00:00Z' }],
      next_page_token: 'more',
    },
  ],
};

export const GHSA_AAAA_BBBB_CCCC: unknown = {
  schema_version: '1.6.0',
  id: 'GHSA-aaaa-bbbb-cccc',
  modified: '2099-01-02T00:00:00Z',
  published: '2099-01-01T00:00:00Z',
  aliases: ['CVE-2099-0001', 'PYSEC-2099-1'],
  summary: 'sample-project reads a file it should not',
  details: 'A longer description that the view does not show.',
  severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N' }],
  affected: [
    {
      package: {
        ecosystem: 'PyPI',
        name: 'sample-project',
        purl: 'pkg:pypi/sample-project',
      },
      ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '2.0.0' }] }],
      database_specific: { source: 'https://example.test/advisories/GHSA-aaaa-bbbb-cccc.json' },
    },
  ],
  references: [
    { type: 'WEB', url: 'https://example.test/sample-project/security' },
    { type: 'ADVISORY', url: 'https://example.test/advisories/GHSA-aaaa-bbbb-cccc' },
    { type: 'PACKAGE', url: 'javascript:alert(1)' },
  ],
  database_specific: { severity: 'HIGH', cwe_ids: ['CWE-22'], github_reviewed: true },
};

export const PYSEC_2099_1: unknown = {
  schema_version: '1.6.0',
  id: 'PYSEC-2099-1',
  modified: '2099-01-02T00:00:00Z',
  published: '2099-01-01T00:00:00Z',
  aliases: ['CVE-2099-0001', 'GHSA-aaaa-bbbb-cccc'],
  details: 'sample-project before 2.0.0 reads a file it should not.',
  affected: [
    {
      package: {
        ecosystem: 'PyPI',
        name: 'sample-project',
        purl: 'pkg:pypi/sample-project',
      },
      ranges: [
        {
          type: 'GIT',
          repo: 'https://code.example.test/sample/sample-project',
          events: [{ introduced: '0' }, { fixed: '0123456789abcdef0123456789abcdef01234567' }],
        },
        { type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '2.0.0' }] },
      ],
      versions: ['1.0.0', '1.2.0', '1.3.0'],
    },
  ],
  references: [
    { type: 'FIX', url: 'https://code.example.test/sample/sample-project/commit/0123456' },
  ],
};

export const PYSEC_2099_2: unknown = {
  schema_version: '1.6.0',
  id: 'PYSEC-2099-2',
  modified: '2099-01-03T00:00:00Z',
  published: '2099-01-03T00:00:00Z',
  details: 'A second vulnerability, recorded by commit only.',
  affected: [
    {
      package: { ecosystem: 'PyPI', name: 'Sample_Project' },
      ranges: [
        {
          type: 'GIT',
          repo: 'https://code.example.test/sample/sample-project',
          events: [{ introduced: '0' }, { fixed: '89abcdef0123456789abcdef0123456789abcdef' }],
        },
      ],
      versions: ['1.0.0', '1.2.0'],
    },
  ],
};
