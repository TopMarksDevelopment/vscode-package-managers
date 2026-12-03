// Runs the real-Composer test suites against each Composer in scripts/composer-versions.json.
//
// Each Composer is the `composer.phar` of that release, downloaded from Composer's GitHub releases
// (or, when GitHub refuses, from getcomposer.org, which serves the same file) and checked against
// the SHA-256 kept in the repository before it is run, so a changed or substituted file is refused
// whichever host served it. A copy is kept in a cache folder, so a version is downloaded once.
// The suites find Composer on the PATH, so each run gets a folder with a `composer` launcher in
// front of it. REQUIRE_COMPOSER=1 makes a suite fail, not skip, when it finds none.
//
//   node scripts/test-composer-versions.mjs                  every version
//   node scripts/test-composer-versions.mjs --only 2.7.8     the versions named, comma separated
//   node scripts/test-composer-versions.mjs --notices        also print the deprecation notices that
//                                                            Composer 2.7 prints under PHP 8.4+
//   node scripts/test-composer-versions.mjs --cache <dir>    where the downloads are kept
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { URL } from 'node:url';

const SUITES = 'extensions/composer-package-manager/src/test/composer*Real.unit.test.ts';
const SOURCES = [
  'https://github.com/composer/composer/releases/download',
  'https://getcomposer.org/download',
];
const NOTICES = [
  'Deprecation Notice: Constant E_STRICT is deprecated since 8.4 in phar:///x/vendor/composer/pcre/src/Silencer.php:36',
  'Deprecation Notice: The predefined locally scoped $http_response_header variable is deprecated since 8.5 in phar:///x/src/Composer/Util/Http/FileGetContents.php:55',
];

function option(name) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const only = option('--only')
  ?.split(',')
  .map((version) => version.trim());
const cache = path.resolve(option('--cache') ?? path.join(tmpdir(), 'top-marks-composer-phars'));
const notices = process.argv.includes('--notices');
const versions = JSON.parse(
  readFileSync(new URL('./composer-versions.json', import.meta.url), 'utf8'),
).filter((entry) => only === undefined || only.includes(entry.version));

if (versions.length === 0 || (only && versions.length !== only.length)) {
  console.error(`No such version in composer-versions.json: ${only?.join(', ') ?? ''}`);
  process.exit(2);
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * The phar's bytes from the first host that serves it, each asked up to three times. A host's
 * refusal (GitHub has answered a runner with an unexplained 618) is not the file being wrong: the
 * SHA-256 below decides that, whichever host served it.
 */
async function download(version) {
  const failures = [];

  for (const source of SOURCES) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const response = await globalThis.fetch(`${source}/${version}/composer.phar`);

        if (response.ok) {
          return Buffer.from(await response.arrayBuffer());
        }

        failures.push(`${new URL(source).host}: HTTP ${response.status}`);
      } catch (error) {
        failures.push(
          `${new URL(source).host}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      await sleep(attempt * 2000);
    }
  }

  throw new Error(`Composer ${version} could not be downloaded (${failures.join('; ')}).`);
}

async function phar({ version, sha256: expected }) {
  const file = path.join(cache, version, 'composer.phar');

  if (existsSync(file) && sha256(readFileSync(file)) === expected) {
    return file;
  }

  const bytes = await download(version);

  if (sha256(bytes) !== expected) {
    throw new Error(`Composer ${version} is not the file this repository pins; it was not used.`);
  }

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  return file;
}

/** A folder holding only a `composer` that runs the phar, put first on the PATH of the run. */
function launcher(file, version) {
  const folder = path.join(cache, version, notices ? 'with-notices' : 'plain');
  mkdirSync(folder, { recursive: true });
  const lines = notices ? NOTICES : [];

  if (process.platform === 'win32') {
    const echoes = lines.map((line) => `@echo ${line.replace(/[&|<>^%]/gu, '^$&')}`);
    writeFileSync(
      path.join(folder, 'composer.bat'),
      ['@echo off', ...echoes, `php "${file}" %*`, 'exit /b %ERRORLEVEL%', ''].join('\r\n'),
    );
  } else {
    const echoes = lines.map((line) => `echo '${line}' >&2`);
    const launcherFile = path.join(folder, 'composer');
    writeFileSync(launcherFile, ['#!/bin/sh', ...echoes, `exec php '${file}' "$@"`, ''].join('\n'));
    chmodSync(launcherFile, 0o755);
  }

  return folder;
}

const results = [];

for (const entry of versions) {
  let file;

  try {
    file = await phar(entry);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  const folder = launcher(file, entry.version);
  const env = {
    ...process.env,
    PATH: `${folder}${path.delimiter}${process.env.PATH ?? ''}`,
    REQUIRE_COMPOSER: '1',
  };

  if (process.getuid?.() === 0) {
    env.COMPOSER_ALLOW_SUPERUSER = '1';
  }

  console.log(`\n=== Composer ${entry.version}${notices ? ' (with deprecation notices)' : ''}`);
  const run = spawnSync('npx', ['tsx', './node_modules/mocha/bin/mocha.js', SUITES], {
    env,
    shell: process.platform === 'win32',
    stdio: 'inherit',
  });

  results.push({ version: entry.version, ok: run.status === 0 });
}

console.log('\nComposer versions:');

for (const { ok, version } of results) {
  console.log(`  ${version}  ${ok ? 'passed' : 'FAILED'}`);
}

process.exit(results.every(({ ok }) => ok) ? 0 : 1);
