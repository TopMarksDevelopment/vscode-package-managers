import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';

import type { LocalServer } from '../../../../../src/family/test/support/localServer';
import { serve } from '../../../../../src/family/test/support/localServer';

/**
 * A package index on this machine, of wheels written here byte by byte: no build tool makes them and
 * no network is asked. It answers the Simple API in its HTML form (PEP 503), which uv, Poetry and pip
 * all read, so the tests that run a real tool, and the capture of the fixture locks, need nothing
 * else.
 */
export interface ScratchPackage {
  readonly name: string;
  /** PEP 508 requirements of the package itself. */
  readonly requires?: readonly string[];
  readonly requiresPython?: string;
  /**
   * Only an sdist, whose build backend writes this file when any of its hooks is called: how a test
   * sees whether a tool built it.
   */
  readonly sdistMarker?: string;
  readonly version: string;
  /** PEP 592: the reason the file is yanked. */
  readonly yanked?: string;
}

export interface ScratchIndex extends LocalServer {
  /** The address a tool is given: `http://127.0.0.1:port/simple/`. */
  readonly simple: string;
}

interface Served {
  readonly body: Buffer;
  readonly file: string;
  readonly package: ScratchPackage;
}

export async function serveScratchIndex(
  packages: readonly ScratchPackage[],
  options: {
    /** Answers before the index does; return true when it has answered. */
    readonly intercept?: (request: IncomingMessage, response: ServerResponse) => boolean;
  } = {},
): Promise<ScratchIndex> {
  const answer = scratchIndexHandler(packages);
  const server = await serve((request, response) => {
    if (!options.intercept?.(request, response)) {
      answer(request, response);
    }
  });

  return { ...server, simple: `${server.origin}/simple/` };
}

/** What the index answers, for a server of the caller's own (the capture script needs a fixed port). */
export function scratchIndexHandler(
  packages: readonly ScratchPackage[],
): (request: IncomingMessage, response: ServerResponse) => void {
  const files = packages.map((entry): Served =>
    entry.sdistMarker === undefined
      ? { body: wheel(entry), file: `${fileName(entry)}-py3-none-any.whl`, package: entry }
      : { body: sdist(entry), file: `${fileName(entry)}.tar.gz`, package: entry },
  );

  return (request, response) => {
    const url = (request.url ?? '').split('?', 1)[0] ?? '';
    const project = /^\/simple\/([^/]+)\/$/u.exec(url)?.[1];
    const file = files.find((candidate) => url === `/files/${candidate.file}`);

    if (file) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end(file.body);
    } else if (project !== undefined && files.some((entry) => entry.package.name === project)) {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(page(files.filter((entry) => entry.package.name === project)));
    } else {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('Not found');
    }
  };
}

function fileName(entry: ScratchPackage): string {
  return `${entry.name.replaceAll('-', '_')}-${entry.version}`;
}

function page(files: readonly Served[]): string {
  const anchors = files.map((entry) => {
    const digest = createHash('sha256').update(entry.body).digest('hex');
    const attributes =
      (entry.package.requiresPython === undefined
        ? ''
        : ` data-requires-python="${escapeHtml(entry.package.requiresPython)}"`) +
      (entry.package.yanked === undefined
        ? ''
        : ` data-yanked="${escapeHtml(entry.package.yanked)}"`);

    return `<a href="../../files/${entry.file}#sha256=${digest}"${attributes}>${entry.file}</a><br>`;
  });

  return `<!DOCTYPE html><html><body>\n${anchors.join('\n')}\n</body></html>\n`;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function metadata(entry: ScratchPackage): string {
  return [
    'Metadata-Version: 2.1',
    `Name: ${entry.name}`,
    `Version: ${entry.version}`,
    `Summary: A scratch package for tests`,
    ...(entry.requiresPython === undefined ? [] : [`Requires-Python: ${entry.requiresPython}`]),
    ...(entry.requires ?? []).map((requirement) => `Requires-Dist: ${requirement}`),
    '',
  ].join('\n');
}

const WHEEL_FILE =
  'Wheel-Version: 1.0\nGenerator: scratch\nRoot-Is-Purelib: true\nTag: py3-none-any\n';

/** A wheel is a zip of the package and its `dist-info`; this one holds a module of one line. */
function wheel(entry: ScratchPackage): Buffer {
  const info = `${fileName(entry)}.dist-info`;
  const module = entry.name.replaceAll('-', '_');
  const entries: [string, string][] = [
    [`${module}/__init__.py`, `__version__ = "${entry.version}"\n`],
    [`${info}/METADATA`, metadata(entry)],
    [`${info}/WHEEL`, WHEEL_FILE],
  ];
  const record = entries
    .map(([name, text]) => {
      const digest = createHash('sha256').update(text).digest('base64url');
      return `${name},sha256=${digest},${String(Buffer.byteLength(text))}`;
    })
    .concat(`${info}/RECORD,,`, '')
    .join('\n');

  return zip([...entries, [`${info}/RECORD`, record]]);
}

/**
 * An sdist whose build backend is in the archive, needs nothing to be installed, and appends a line
 * to the marker file whenever a hook is called. Nothing here runs it: a tool does, or does not.
 */
function sdist(entry: ScratchPackage): Buffer {
  const folder = fileName(entry);
  const marker = JSON.stringify(entry.sdistMarker);
  const info = `${folder}.dist-info`;
  const backend = `import os, pathlib, zipfile
def _mark(hook):
    with open(${marker}, "a") as f:
        f.write(hook + "\\n")
def get_requires_for_build_wheel(config_settings=None):
    _mark("get_requires_for_build_wheel")
    return []
def prepare_metadata_for_build_wheel(metadata_directory, config_settings=None):
    _mark("prepare_metadata_for_build_wheel")
    d = pathlib.Path(metadata_directory) / "${info}"
    d.mkdir()
    (d / "METADATA").write_text(${JSON.stringify(metadata(entry))})
    (d / "WHEEL").write_text(${JSON.stringify(WHEEL_FILE)})
    return d.name
def build_wheel(wheel_directory, config_settings=None, metadata_directory=None):
    _mark("build_wheel")
    name = "${folder}-py3-none-any.whl"
    with zipfile.ZipFile(os.path.join(wheel_directory, name), "w") as z:
        z.writestr("${info}/METADATA", ${JSON.stringify(metadata(entry))})
        z.writestr("${info}/WHEEL", ${JSON.stringify(WHEEL_FILE)})
        z.writestr("${info}/RECORD", "")
    return name
`;
  const pyproject = `[build-system]\nrequires = []\nbuild-backend = "scratch_backend"\nbackend-path = ["."]\n\n[project]\nname = "${entry.name}"\nversion = "${entry.version}"\ndynamic = ["dependencies"]\n`;

  return gzipSync(
    tar([
      [`${folder}/scratch_backend.py`, backend],
      [`${folder}/pyproject.toml`, pyproject],
      [
        `${folder}/PKG-INFO`,
        `Metadata-Version: 1.0\nName: ${entry.name}\nVersion: ${entry.version}\n`,
      ],
    ]),
  );
}

const CRC_TABLE = Array.from({ length: 256 }, (_unused, index) => {
  let value = index;

  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }

  return value >>> 0;
});

function crc32(data: Buffer): number {
  let crc = 0xffffffff;

  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

/** A zip with every file stored, not compressed: the least a wheel can be. */
function zip(entries: readonly (readonly [string, string])[]): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;

  for (const [name, text] of entries) {
    const data = Buffer.from(text);
    const file = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);

    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(0x00210000, 10);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(file.length, 26);

    const central = Buffer.alloc(46);

    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(0x00210000, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(file.length, 28);
    central.writeUInt32LE(offset, 42);

    parts.push(local, file, data);
    directory.push(central, file);
    offset += local.length + file.length + data.length;
  }

  const directorySize = directory.reduce((size, part) => size + part.length, 0);
  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...parts, ...directory, end]);
}

/** A tar of ordinary files, in the `ustar` layout. */
function tar(entries: readonly (readonly [string, string])[]): Buffer {
  const blocks: Buffer[] = [];

  for (const [name, text] of entries) {
    const data = Buffer.from(text);
    const header = Buffer.alloc(512);

    header.write(name, 0, 100);
    header.write('0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write('00000000000\0', 136);
    header.write('        ', 148);
    header.write('0', 156);
    header.write('ustar\0', 257);
    header.write('00', 263);

    const sum = header.reduce((total, byte) => total + byte, 0);

    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }

  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
