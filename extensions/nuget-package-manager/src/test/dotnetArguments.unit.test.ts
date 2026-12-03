import assert from 'node:assert/strict';

import {
  addSourceArguments,
  removeSourceArguments,
  sourceStateArguments,
} from '../extension/sources/dotnetArguments';

const CONFIG = '/workspace/NuGet.Config';

describe('the arguments of a source change', () => {
  it('are the verbs and the values, with the file named so dotnet writes to that one', () => {
    assert.deepEqual(
      addSourceArguments('https://feed.example.test/v3/index.json', 'team', CONFIG),
      [
        'nuget',
        'add',
        'source',
        'https://feed.example.test/v3/index.json',
        '--name',
        'team',
        '--configfile',
        CONFIG,
      ],
    );
    assert.deepEqual(sourceStateArguments(false, 'team', CONFIG), [
      'nuget',
      'disable',
      'source',
      'team',
      '--configfile',
      CONFIG,
    ]);
    assert.deepEqual(sourceStateArguments(true, 'team', CONFIG).slice(0, 2), ['nuget', 'enable']);
    assert.deepEqual(removeSourceArguments('team', CONFIG), [
      'nuget',
      'remove',
      'source',
      'team',
      '--configfile',
      CONFIG,
    ]);
  });

  it('never carry a source name that dotnet would read as an option', () => {
    for (const name of [
      '--configfile',
      '--configfile=/home/user/.nuget/NuGet/NuGet.Config',
      '-h',
      '--',
    ]) {
      assert.throws(() => sourceStateArguments(false, name, CONFIG), /option/u, name);
      assert.throws(() => sourceStateArguments(true, name, CONFIG), /option/u, name);
      assert.throws(() => removeSourceArguments(name, CONFIG), /option/u, name);
      assert.throws(
        () => addSourceArguments('https://feed.example.test/', name, CONFIG),
        /option/u,
        name,
      );
    }
  });

  it('never carry an address that dotnet would read as an option, and never repeat it', () => {
    for (const location of [
      '--password',
      '-s',
      '--store-password-in-clear-text',
      '--configfile=x',
    ]) {
      assert.throws(
        () => addSourceArguments(location, 'team', CONFIG),
        (error: unknown) =>
          error instanceof Error &&
          /option/u.test(error.message) &&
          !error.message.includes(location),
        location,
      );
    }
  });

  it('refuse an empty value and one with a line break or a null', () => {
    for (const value of ['', '   ', 'a\nb', 'a\0b']) {
      assert.throws(() => removeSourceArguments(value, CONFIG), Error, JSON.stringify(value));
      assert.throws(() => addSourceArguments(value, 'team', CONFIG), Error, JSON.stringify(value));
    }
  });
});
