import { crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** One version of a generated module. */
export interface ProxyVersion {
  /** The `go` line of its go.mod; none is written when it is left out. */
  readonly go?: string;
  /** The requirements its go.mod has, by module path. */
  readonly requires?: Readonly<Record<string, string>>;
  /** Written above the `module` line, for example `// Deprecated: use b instead.` */
  readonly header?: string;
  /** Written after the requirements, for example a `retract` directive. */
  readonly footer?: string;
  /** What its `.info` says it was made at (RFC 3339); the same day for every version if left out. */
  readonly time?: string;
}

export interface ProxyModule {
  readonly path: string;
  readonly versions: Readonly<Record<string, ProxyVersion>>;
}

/** The escaping the module proxy protocol uses for upper case. */
const escaped = (text: string): string => text.replace(/[A-Z]/gu, (c) => `!${c.toLowerCase()}`);

export function goModOf(module: string, version: ProxyVersion): string {
  const requires = Object.entries(version.requires ?? {});

  return [
    ...(version.header ? [version.header] : []),
    `module ${module}`,
    ...(version.go ? ['', `go ${version.go}`] : []),
    ...(requires.length > 0
      ? ['', 'require (', ...requires.map(([name, wanted]) => `\t${name} ${wanted}`), ')']
      : []),
    ...(version.footer ? ['', version.footer] : []),
    '',
  ].join('\n');
}

/**
 * A zip of one file after another, stored without compression: all a module zip needs, and it keeps
 * the helper free of a dependency. Names carry `module@version/` as Go requires.
 */
export function storedZip(files: Readonly<Record<string, string>>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;

  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(text);
    const checksum = crc32(data);
    const header = Buffer.alloc(30);

    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    local.push(header, nameBytes, data);

    const entry = Buffer.alloc(46);

    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(checksum, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += header.length + nameBytes.length + data.length;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...local, directory, end]);
}

/**
 * Writes a module proxy into a folder, in the protocol's layout (`list`, `.info`, `.mod`, `.zip`), so
 * `GOPROXY=file://…` serves it with no network. The modules are generated, not captured: each is a
 * go.mod and one source file, which is all `go get` and `go mod download` need of them.
 */
export function writeFolderProxy(root: string, modules: readonly ProxyModule[]): string {
  for (const module of modules) {
    const folder = path.join(root, ...escaped(module.path).split('/'), '@v');

    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'list'), `${Object.keys(module.versions).join('\n')}\n`);

    for (const [version, facts] of Object.entries(module.versions)) {
      const goMod = goModOf(module.path, facts);
      const name =
        module.path
          .split('/')
          .filter((element) => !/^v\d+$/u.test(element))
          .pop() ?? 'x';
      const prefix = `${module.path}@${version}`;

      writeFileSync(
        path.join(folder, `${escaped(version)}.info`),
        JSON.stringify({ Time: facts.time ?? '2024-01-01T00:00:00Z', Version: version }),
      );
      writeFileSync(path.join(folder, `${escaped(version)}.mod`), goMod);
      writeFileSync(
        path.join(folder, `${escaped(version)}.zip`),
        storedZip({
          [`${prefix}/go.mod`]: goMod,
          [`${prefix}/${name.replace(/[^A-Za-z0-9]/gu, '')}.go`]: `package ${name.replace(/[^A-Za-z0-9]/gu, '') || 'x'}\n`,
        }),
      );
    }
  }

  return pathToFileURL(root).href;
}
