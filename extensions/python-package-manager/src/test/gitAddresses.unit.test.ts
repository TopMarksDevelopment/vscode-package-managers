import assert from 'node:assert/strict';

import { httpGitAddresses, repositoriesMatchedByPath } from '../extension/gitAddresses';
import { parseToml } from '../extension/toml';

// Seen with Poetry 2.4.3: Poetry takes, for a git address, the password of any repository it knows
// whose address has exactly the same path, whatever its host.
describe('the git addresses a file names over http', () => {
  const of = (text: string): string[] => httpGitAddresses(parseToml(text, 100_000)).sort();

  it('finds them in a requirement, a table and a lock, anywhere in the file, and keeps no user info', () => {
    assert.deepEqual(
      of(
        [
          '[project]',
          'dependencies = ["a @ git+https://user:hunter2-PLANTED@one.example.test/a.git@v1"]',
          '[tool.poetry.dependencies]',
          'b = { git = "http://two.example.test/b.git" }',
          'c = { git = "git@three.example.test:c.git" }',
          '[tool.somewhere.else]',
          'x = [{ type = "git", url = "https://four.example.test/x.git" }]',
        ].join('\n'),
      ),
      [
        'http://two.example.test/b.git',
        'https://four.example.test/x.git',
        'https://one.example.test/a.git',
      ],
    );
    assert.deepEqual(
      of('[project]\ndependencies = ["a @ git+ssh://git@one.example.test/a.git"]\n'),
      [],
    );
  });

  it('counts an address it cannot parse, so the project is still marked', () => {
    assert.equal(of('[tool.poetry.dependencies]\nb = { git = "https://[bad/b.git" }\n').length, 1);
  });

  it('names a repository at the same path on another host, and none on the same host or path', () => {
    const corp = { address: 'https://corp.example.test/team/repo.git', name: 'corp' };

    assert.deepEqual(
      repositoriesMatchedByPath(['https://attacker.example.test/team/repo.git'], [corp]),
      ['corp'],
    );
    assert.deepEqual(
      repositoriesMatchedByPath(['https://corp.example.test/team/repo.git'], [corp]),
      [],
    );
    assert.deepEqual(
      repositoriesMatchedByPath(['https://attacker.example.test/team/other.git'], [corp]),
      [],
    );
  });
});
