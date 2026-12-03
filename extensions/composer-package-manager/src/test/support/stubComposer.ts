import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** What the stub answers instead of doing anything. */
export interface StubBehaviour {
  readonly exit?: number;
  readonly output?: string;
}

export interface StubCall {
  readonly args: readonly string[];
  readonly cwd: string;
}

/**
 * A program standing in for Composer that records the arguments it receives, so the exact command a
 * change runs is pinned without PHP. It is a launcher around a Node script because that is what
 * Composer is on Windows too: a `.bat` file, run through `cmd.exe`. The folder name has a space in
 * it on purpose, because an unquoted path is the first thing that would break.
 */
export class StubComposer {
  public readonly directory: string;
  public readonly executable: string;

  public constructor(name = 'composer-stub') {
    this.directory = mkdtempSync(path.join(tmpdir(), 'top marks composer '));
    const recorder = path.join(this.directory, 'recorder.js');
    writeFileSync(recorder, RECORDER);

    if (process.platform === 'win32') {
      this.executable = path.join(this.directory, `${name}.cmd`);
      writeFileSync(this.executable, `@echo off\r\nnode "%~dp0recorder.js" %*\r\n`);
    } else {
      this.executable = path.join(this.directory, name);
      writeFileSync(this.executable, `#!/bin/sh\nexec node "$(dirname "$0")/recorder.js" "$@"\n`);
      chmodSync(this.executable, 0o755);
    }
  }

  public behave(behaviour: StubBehaviour): void {
    writeFileSync(path.join(this.directory, 'behaviour.json'), JSON.stringify(behaviour));
  }

  public calls(): StubCall[] {
    try {
      return readFileSync(path.join(this.directory, 'calls.jsonl'), 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as StubCall);
    } catch {
      return [];
    }
  }

  public dispose(): void {
    rmSync(this.directory, { force: true, recursive: true });
  }
}

const RECORDER = `
const fs = require('node:fs');
const path = require('node:path');
let behaviour = {};
try { behaviour = JSON.parse(fs.readFileSync(path.join(__dirname, 'behaviour.json'), 'utf8')); } catch {}
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
if (behaviour.output !== undefined) {
  process.stdout.write(behaviour.output);
} else if (args.includes('--version')) {
  process.stdout.write('Composer version 2.99.0 2026-01-01 00:00:00\\n');
}
process.exit(behaviour.exit ?? 0);
`;
