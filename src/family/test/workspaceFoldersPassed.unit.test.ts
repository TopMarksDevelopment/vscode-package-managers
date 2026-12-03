import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.join(__dirname, '..', '..', '..');
const EXTENSIONS = path.join(ROOT, 'extensions');

/**
 * The only files of the shipped code that start a program, each of which gives it a `PATH` by the
 * family's rule and is tested for it. A new start has to be added here by hand, and so is looked at
 * when it is.
 */
const STARTERS = [
  'extensions/cargo-package-manager/src/extension/cargoRunner.ts',
  'extensions/composer-package-manager/src/extension/composerRunner.ts',
  'extensions/dart-package-manager/src/extension/pubRunner.ts',
  'extensions/go-package-manager/src/extension/goRunner.ts',
  'extensions/javascript-package-manager/src/extension/commands.ts',
  'extensions/nuget-package-manager/src/extension/sources/dotnetRunner.ts',
  'extensions/python-package-manager/src/extension/toolRunner.ts',
  'src/family/extension/commandRunner.ts',
];

/**
 * What starts a program: the family's `runProcess`, as a word so a renamed import is caught too,
 * Node.js's own calls or their module, and VS Code's tasks and terminals.
 */
const STARTS =
  /\brunProcess\b|\bexecFile(?:Sync)?\(|\bspawn|\bfork\(|child_process|\bShellExecution\b|\bProcessExecution\b|\bcreateTerminal\b|\bsendText\b/u;

/**
 * Every call in an extension's own code that finds a program or starts one under the family's
 * `PATH` rule: a locator, a lookup or a runner that takes the workspace folders.
 */
const CALL =
  /(?<!function )\b(new \w+Locator|create\w+Runner|workspace\w+Runner|dartVersionProbe|pubEnvironment|resolveDotnet|runDotnet|locateExecutable|findOnPath)\(/gu;

/** A list that names no folder, which would put every workspace folder back in reach. */
const EMPTY = /workspaceFolders\s*:\s*(?:\(\)\s*=>\s*)?\[\s*\]/u;

function productionSources(folder: string, skip = ['test', 'webview']): string[] {
  return readdirSync(folder).flatMap((name) => {
    const location = path.join(folder, name);

    if (statSync(location).isDirectory()) {
      return [...skip, 'node_modules', 'out', 'media'].includes(name)
        ? []
        : productionSources(location, skip);
    }

    return name.endsWith('.ts') && !name.endsWith('.d.ts') ? [location] : [];
  });
}

/** The text between the call's parentheses, which may span lines. */
function argumentsOf(text: string, open: number): string {
  let depth = 0;

  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') {
      depth += 1;
    } else if (text[index] === ')') {
      depth -= 1;

      if (depth === 0) {
        return text.slice(open + 1, index);
      }
    }
  }

  return text.slice(open + 1);
}

/** What a call must be handed for the rule to know the workspace. */
function handsOverFolders(callee: string, args: string): boolean {
  if (callee.startsWith('workspace') && callee.endsWith('Runner')) {
    return /\bworkspace\b/u.test(args);
  }

  return /\bworkspaceFolders\b/u.test(args) && !EMPTY.test(args);
}

describe('every extension hands the workspace folders to the PATH rule', () => {
  const calls = readdirSync(EXTENSIONS)
    .filter((name) => name.endsWith('-package-manager'))
    .flatMap((name) =>
      productionSources(path.join(EXTENSIONS, name, 'src')).flatMap((file) => {
        const text = readFileSync(file, 'utf8');

        return [...text.matchAll(CALL)].map((match) => ({
          args: argumentsOf(text, (match.index ?? 0) + match[0].length - 1),
          callee: (match[1] ?? '').replace(/^new /u, ''),
          where: `${path.relative(EXTENSIONS, file)}:${String(text.slice(0, match.index).split('\n').length)}`,
        }));
      }),
    );

  it('finds the calls it checks, in every manager that runs a program', () => {
    for (const manager of ['cargo', 'composer', 'dart', 'go', 'javascript', 'nuget', 'python']) {
      assert.ok(
        calls.some(({ where }) => where.startsWith(`${manager}-package-manager`)),
        manager,
      );
    }
  });

  it('passes the folders on at every one, never an empty list', () => {
    const missing = calls
      .filter(({ args, callee }) => !handsOverFolders(callee, args))
      .map(({ callee, where }) => `${where} ${callee}`);

    assert.deepEqual(missing, []);
  });
});

describe('only the listed runners start a program', () => {
  it('finds runProcess, execFile, spawn, fork, child_process, a task or a terminal in no other shipped file', () => {
    const shipped = [
      path.join(ROOT, 'src', 'family'),
      ...readdirSync(EXTENSIONS)
        .map((name) => path.join(EXTENSIONS, name, 'src'))
        .filter((folder) => existsSync(folder)),
    ].flatMap((folder) => productionSources(folder, ['test']));
    const starting = shipped
      .filter((file) => STARTS.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .sort();

    assert.deepEqual(starting, [...STARTERS].sort());
  });
});
