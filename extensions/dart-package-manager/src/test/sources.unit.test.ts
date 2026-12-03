import assert from 'node:assert/strict';

import { discoverProjects } from '../extension/projects';
import { redactingRunner } from '../extension/pubRunner';
import { MAX_TOKENS_FILE_CHARACTERS, parsePubTokens, PubCredentials } from '../extension/pubTokens';
import { defaultRepositoryOf } from '../extension/routes';
import { buildSources } from '../extension/sources';
import { memoryFiles } from './support/files';

const TOKEN = 'PLANTED-S3CR3T-sources-token';

const files = (): ReturnType<typeof memoryFiles> =>
  memoryFiles({
    'app/pubspec.yaml': [
      'name: app',
      'dependencies:',
      '  http: ^1.0.0',
      '  a: {hosted: "https://corp.example/one", version: ^1.0.0}',
      '  b: {hosted: "https://corp.example/two", version: ^1.0.0}',
      '  c: {hosted: "https://other.example", version: ^1.0.0}',
    ].join('\n'),
    'lib/pubspec.yaml':
      'name: lib\ndependencies:\n  a: {hosted: "https://corp.example/one", version: ^1.0.0}\n',
  });

const TOKENS = JSON.stringify({
  hosted: [
    { token: TOKEN, url: 'https://corp.example/one' },
    { env: 'CORP_TWO', url: 'https://corp.example/two' },
    { token: TOKEN, url: 'http://other.example' },
  ],
  version: 1,
});

async function sources(
  trusted: boolean,
  credentials: PubCredentials,
  env: Readonly<Record<string, string>> = {},
  accessProblem: (url: string) => string | undefined = () => undefined,
): Promise<ReturnType<typeof buildSources>> {
  const defaultRoute = defaultRepositoryOf(env);
  const discovery = await discoverProjects(files(), { defaultRoute, trusted });

  return buildSources({ accessProblem, credentials, defaultRoute, discovery, trusted });
}

describe('the Sources tab’s rows', () => {
  it('lists the default, each hosted address by host, and the token file, saying where each token comes from', async () => {
    const rows = await sources(true, parsePubTokens(TOKENS, { CORP_TWO: TOKEN }));

    assert.deepEqual(
      rows.map((row) => [row.kind, row.name, row.queried, row.token, row.usedBy]),
      [
        [
          'default',
          'pub.dev',
          true,
          'No token: your pub-tokens.json has none for this address',
          ['app'],
        ],
        [
          'hosted',
          'corp.example',
          true,
          'A token from your pub-tokens.json is sent to it',
          ['app', 'lib'],
        ],
        ['hosted', 'corp.example', true, 'A token from CORP_TWO is sent to it', ['app']],
        [
          'hosted',
          'other.example',
          true,
          'No token: your pub-tokens.json has none for this address',
          ['app'],
        ],
        ['tokens', 'pub-tokens.json', true, undefined, []],
      ],
    );
    assert.match(rows[1]?.origin ?? '', /one of 2 addresses on this host/u);
    assert.match(rows[4]?.reason ?? '', /^3 entries read$/u);
    assert.ok(
      rows.every((row) => !JSON.stringify(row).includes('/one')),
      'no path, even as a key',
    );
  });

  it('says why an entry is not used, and what a repository said of a token', async () => {
    const rows = await sources(true, parsePubTokens(TOKENS, {}), {}, (url) =>
      url === 'https://corp.example/one/'
        ? 'It did not accept the token your pub-tokens.json has for it (401).'
        : undefined,
    );

    assert.equal(
      rows[1]?.token,
      'It did not accept the token your pub-tokens.json has for it (401)',
    );
    assert.match(rows[2]?.token ?? '', /CORP_TWO is not set/u);
  });

  it('reads no token and asks no hosted address in an untrusted workspace, and says so', async () => {
    const rows = await sources(false, PubCredentials.none('notRead', 'Read once trusted.'));

    assert.ok(
      rows
        .filter((row) => row.kind !== 'tokens')
        .every((row) => /until the workspace is trusted/u.test(row.token ?? '')),
    );
    assert.ok(rows.filter((row) => row.kind === 'hosted').every((row) => !row.queried));
    assert.match(rows.at(-1)?.reason ?? '', /Not read until the workspace is trusted/u);
  });

  it('shows a refused PUB_HOSTED_URL without its value', async () => {
    const rows = await sources(true, PubCredentials.none('missing'), {
      PUB_HOSTED_URL: 'https://user:hunter2@mirror.example',
    });

    assert.equal(rows[0]?.name, 'Address not shown');
    assert.ok(!JSON.stringify(rows).includes('hunter2'));
  });
});

describe('pub’s output during a change', () => {
  it('has every token value of the user’s taken out', async () => {
    const credentials = parsePubTokens(TOKENS, { CORP_TWO: `${TOKEN}-two` });
    const run = redactingRunner(
      () =>
        Promise.resolve({
          code: 1,
          output: `Authentication error: message="${TOKEN} and ${TOKEN}-two"`,
        }),
      (text) => credentials.redact(text),
    );
    const result = await run({ args: [], command: '/dart' }, '/ws');

    assert.ok(!result.output.includes(TOKEN), result.output);
  });

  it('is hidden whole when pub-tokens.json is too large to read in full', async () => {
    const credentials = parsePubTokens(`${TOKENS}${' '.repeat(MAX_TOKENS_FILE_CHARACTERS)}`, {});
    const run = redactingRunner(
      () => Promise.resolve({ code: 1, output: `Authentication error: message="${TOKEN}"` }),
      (text) => credentials.redactPubOutput(text),
    );
    const result = await run({ args: [], command: '/dart' }, '/ws');

    assert.ok(!result.output.includes(TOKEN), result.output);
    assert.equal(result.code, 1);
  });
});
