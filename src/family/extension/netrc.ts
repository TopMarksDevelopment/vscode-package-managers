import path from 'node:path';

/** A real `.netrc` is a few lines; a file over this is not read. */
export const MAX_NETRC_CHARACTERS = 1_000_000;
const MAX_ENTRIES = 5000;
const MAX_VALUE = 4096;
/** A control character cannot be part of a header value. */
function hasControl(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);

    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }

  return false;
}

/**
 * The logins and passwords of the user's own `.netrc`, which Go, pip, uv and Poetry each send as
 * Basic authentication to the machine an entry names. They are held in a private field and the
 * object prints as nothing; the one way to read one is to ask for the header of a host, which a
 * client does when it makes a request.
 *
 * Shared by the Go and Python managers: a credential file has one reader, so a fault found in it is
 * mended once.
 */
export class Netrc {
  readonly #entries: ReadonlyMap<string, string>;

  public constructor(entries: ReadonlyMap<string, string>) {
    this.#entries = entries;
  }

  /**
   * The `Authorization` header for a machine exactly as an entry names it, or undefined. What a
   * caller passes is its tool's rule: Go matches `host[:port]` as the address writes it (seen with
   * Go 1.24.7: an entry for `host` is not used for `host:8443`); Python's tools match the host
   * without its port.
   */
  public authorization(hostPort: string): string | undefined {
    return this.#entries.get(hostPort);
  }

  public toJSON(): Record<string, never> {
    return {};
  }

  public toString(): string {
    return 'Netrc';
  }
}

export const NO_NETRC = new Netrc(new Map());

/** A user name and password as the one header value of Basic authentication, or undefined. */
export function basicAuthorization(login: string, password: string): string | undefined {
  return login === '' ||
    login.includes(':') ||
    login.length > MAX_VALUE ||
    password.length > MAX_VALUE ||
    hasControl(login) ||
    hasControl(password)
    ? undefined
    : `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;
}

/**
 * `machine`, `login` and `password` as Go reads them (`cmd/go/internal/auth`, Go 1.24.7): each line
 * is pairs of words, `machine` starts an entry, an entry counts once it has all three, `macdef`
 * skips its lines up to a blank one, and `default` ends the reading (this view does not use a
 * default entry, which would send a credential to a host nobody named). The first entry of a
 * machine wins.
 *
 * Narrower than Go in two places, as `curl` and Python's `netrc` read them: a `default` ends the
 * reading wherever it stands, where Go stops only at one that ends a line and could finish the
 * entry before it with the default's password; and a line whose first word starts with `#` is a
 * comment, which Go could read as a live entry. Either way less is sent, never more.
 */
export function parseNetrc(text: string): Netrc {
  const entries = new Map<string, string>();
  let machine = '';
  let login = '';
  let password = '';
  let inMacro = false;
  let start = 0;

  while (start <= text.length && entries.size < MAX_ENTRIES) {
    const next = text.indexOf('\n', start);
    const end = next === -1 ? text.length : next;
    const line = text.slice(start, end);

    start = end + 1;

    if (inMacro) {
      inMacro = line.trim() !== '';
    } else {
      const words = line.split(/\s+/u).filter((word) => word !== '' && word !== '\r');
      let index = 0;

      if (words[0]?.startsWith('#') === true) {
        words.length = 0;
      }

      const ends = words.findIndex((word, at) => word === 'default' && at % 2 === 0);

      if (ends !== -1) {
        words.length = ends;
      }

      for (; index < words.length - 1; index += 2) {
        const value = words[index + 1] ?? '';

        switch (words[index]) {
          case 'machine':
            machine = value;
            login = '';
            password = '';
            break;
          case 'login':
            login = value;
            break;
          case 'password':
            password = value;
            break;
          case 'macdef':
            inMacro = true;
            break;
          default:
            break;
        }

        if (machine !== '' && login !== '' && password !== '') {
          const header = basicAuthorization(login, password);

          if (header !== undefined && !entries.has(machine)) {
            entries.set(machine, header);
          }

          machine = '';
          login = '';
          password = '';
        }
      }

      if (ends !== -1) {
        break;
      }
    }

    if (next === -1) {
      break;
    }
  }

  return new Netrc(entries);
}

/**
 * The file Go reads: `NETRC`, else `.netrc` in the home folder (`_netrc` on Windows). Undefined for a
 * path that is not absolute, which would be resolved in whichever folder the host runs in.
 */
export function netrcFile(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  home: string,
): string | undefined {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const chosen =
    env.NETRC || (home ? flavour.join(home, platform === 'win32' ? '_netrc' : '.netrc') : '');

  return chosen !== '' && flavour.isAbsolute(chosen) ? chosen : undefined;
}
