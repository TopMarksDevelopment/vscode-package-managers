import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';

import { runProcess, withoutCurrentDirectoryLookup } from '../extension/commandRunner';

const node = process.execPath;

describe('withoutCurrentDirectoryLookup', () => {
  it('keeps cmd.exe from running a binary out of the project folder', () => {
    const base = { PATH: 'C:\\bin' };

    assert.deepEqual(withoutCurrentDirectoryLookup(base, 'win32'), {
      NoDefaultCurrentDirectoryInExePath: '1',
      PATH: 'C:\\bin',
    });
    assert.deepEqual(base, { PATH: 'C:\\bin' });
  });

  it('adds nothing where there is no cmd.exe', () => {
    assert.deepEqual(withoutCurrentDirectoryLookup({ PATH: '/bin' }, 'linux'), { PATH: '/bin' });
  });
});

describe('runProcess', () => {
  it('reports a zero exit with everything the program wrote', async () => {
    const result = await runProcess(
      node,
      ['-e', 'process.stdout.write("out;"); process.stderr.write("err")'],
      { cwd: tmpdir() },
    );

    assert.equal(result.code, 0);
    assert.equal(result.output, 'out;err');
  });

  it("reports the program's own exit code", async () => {
    const result = await runProcess(node, ['-e', 'console.error("refused"); process.exit(3)'], {
      cwd: tmpdir(),
    });

    assert.equal(result.code, 3);
    assert.match(result.output, /refused/u);
  });

  it('runs in the given directory', async () => {
    const result = await runProcess(node, ['-p', 'process.cwd()'], { cwd: tmpdir() });

    assert.equal(result.output.trim().toLowerCase(), tmpdir().toLowerCase());
  });

  it('reports a program that cannot be started as a failure that says why', async () => {
    const result = await runProcess('top-marks-no-such-program', [], { cwd: tmpdir() });

    assert.equal(result.code, 1);
    assert.match(result.output, /ENOENT/u);
  });

  it('adds to the environment it passes on, and passes it on whole otherwise', async () => {
    const read = ['-p', 'process.env.TOP_MARKS_PROBE ?? "unset"'];

    assert.equal(
      (
        await runProcess(node, read, {
          cwd: tmpdir(),
          env: { ...process.env, TOP_MARKS_PROBE: '1' },
        })
      ).output.trim(),
      '1',
    );
    assert.equal((await runProcess(node, read, { cwd: tmpdir() })).output.trim(), 'unset');
  });
});
