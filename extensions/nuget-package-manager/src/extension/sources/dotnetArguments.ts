import { readsAsOption } from '../../../../../src/family/extension/arguments';

/**
 * The arguments of each `dotnet nuget` call that names a source. A name comes from a `NuGet.Config`
 * the repository wrote and an address is typed by the user, and `dotnet` offers no `--` to end its
 * options, so a value that would be read as one (`--configfile=…`, `--password`) is refused here,
 * where it becomes an argument. A reason never repeats an address: it may hold a credential.
 */
function plain(value: string, what: string): string {
  if (value.trim() === '' || /[\0\r\n]/u.test(value)) {
    throw new Error(`The ${what} is empty or holds a line break.`);
  }

  if (readsAsOption(value)) {
    throw new Error(`The ${what} starts like an option, which dotnet would not read as a value.`);
  }

  return value;
}

export function addSourceArguments(location: string, name: string, configFile: string): string[] {
  return [
    'nuget',
    'add',
    'source',
    plain(location, 'source address'),
    '--name',
    plain(name, 'source name'),
    '--configfile',
    configFile,
  ];
}

export function sourceStateArguments(enabled: boolean, name: string, configFile: string): string[] {
  return [
    'nuget',
    enabled ? 'enable' : 'disable',
    'source',
    plain(name, 'source name'),
    '--configfile',
    configFile,
  ];
}

export function removeSourceArguments(name: string, configFile: string): string[] {
  return ['nuget', 'remove', 'source', plain(name, 'source name'), '--configfile', configFile];
}

/** Why a declared source cannot be changed from here, or nothing when it can. */
export function unchangeableName(name: string): string | undefined {
  try {
    plain(name, 'source name');
    return undefined;
  } catch {
    return 'Its name starts like an option, which dotnet would not accept as a name; rename it in the file that declares it.';
  }
}
