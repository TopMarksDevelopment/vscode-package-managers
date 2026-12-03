import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

/** One version of a package the scratch repository serves, written here for the purpose. */
export interface ScratchPackage {
  readonly dependencies?: Readonly<Record<string, string>>;
  /** Files of the package besides its `pubspec.yaml`, by path inside the archive. */
  readonly files?: Readonly<Record<string, string>>;
  /** Its pubspec's `environment.flutter`. */
  readonly flutter?: string;
  readonly name: string;
  readonly retracted?: boolean;
  /** Its pubspec's `environment.sdk`; `^3.0.0` when absent. */
  readonly sdk?: string;
  readonly version: string;
}

export interface ScratchRepository {
  close(): Promise<void>;
  /** Every request path the server was asked for, in order. */
  readonly requests: readonly string[];
  /** The hosted URL, ending in `/`: `http://127.0.0.1:<port>/pub/`. */
  readonly url: string;
}

/** A field of a tar header: text padded with NULs to its width. */
function field(text: string, width: number): Buffer {
  const buffer = Buffer.alloc(width);

  buffer.write(text, 'latin1');
  return buffer;
}

const octal = (value: number, width: number): Buffer =>
  field(`${value.toString(8).padStart(width - 1, '0')}\0`, width);

/** A ustar archive of regular files, which is all pub reads of a package. */
export function tarOf(files: Readonly<Record<string, string>>): Buffer {
  const blocks: Buffer[] = [];

  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text, 'utf8');
    const header = Buffer.concat([
      field(name, 100),
      octal(0o644, 8),
      octal(0, 8),
      octal(0, 8),
      octal(body.length, 12),
      octal(0, 12),
      field('        ', 8),
      field('0', 1),
      field('', 100),
      field('ustar\0', 6),
      field('00', 2),
      field('', 32),
      field('', 32),
      octal(0, 8),
      octal(0, 8),
      field('', 155),
      field('', 12),
    ]);
    const sum = header.reduce((total, byte) => total + byte, 0);

    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }

  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

function pubspecOf(entry: ScratchPackage): string {
  const environment = [`  sdk: '${entry.sdk ?? '^3.0.0'}'`];

  if (entry.flutter !== undefined) {
    environment.push(`  flutter: '${entry.flutter}'`);
  }

  const dependencies = Object.entries(entry.dependencies ?? {}).map(
    ([name, constraint]) => `  ${name}: '${constraint}'`,
  );

  return [
    `name: ${entry.name}`,
    `version: ${entry.version}`,
    `description: Written for a test of the Dart manager.`,
    'environment:',
    ...environment,
    ...(dependencies.length > 0 ? ['dependencies:', ...dependencies] : []),
    '',
  ].join('\n');
}

/**
 * Writes a pub repository into `folder` (the listings under `api/packages/` and the archives under
 * `packages/`) and serves that folder on 127.0.0.1, under `/pub/`, as the repository specification
 * lays it out. Nothing it serves comes from anywhere but this file's caller. A listing is served as
 * `application/vnd.pub.v2+json`; an advisories request gets a 404, as from a repository with none.
 */
export async function serveScratchRepository(
  folder: string,
  packages: readonly ScratchPackage[],
): Promise<ScratchRepository> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const address = new URL(request.url ?? '/', 'http://127.0.0.1');

    requests.push(address.pathname);

    const relative = address.pathname.replace(/^\/pub\//u, '');
    const file = path.join(folder, ...relative.split('/'));

    if (
      !address.pathname.startsWith('/pub/') ||
      relative.split('/').some((segment) => segment === '..' || segment === '') ||
      !file.startsWith(`${folder}${path.sep}`) ||
      !statSync(file, { throwIfNoEntry: false })?.isFile()
    ) {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('{"error":{"code":"NotFound","message":"Not found."}}');
      return;
    }

    response.writeHead(200, {
      'content-type': relative.startsWith('api/')
        ? 'application/vnd.pub.v2+json'
        : 'application/octet-stream',
    });
    response.end(readFileSync(file));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${String(port)}/pub/`;
  const byName = new Map<string, ScratchPackage[]>();

  for (const entry of packages) {
    byName.set(entry.name, [...(byName.get(entry.name) ?? []), entry]);
  }

  for (const [name, versions] of byName) {
    const listed = versions.map((entry) => {
      const pubspec = pubspecOf(entry);
      const archive = gzipSync(tarOf({ 'pubspec.yaml': pubspec, ...entry.files }));
      const archivePath = path.join(
        folder,
        'packages',
        name,
        'versions',
        `${entry.version}.tar.gz`,
      );

      mkdirSync(path.dirname(archivePath), { recursive: true });
      writeFileSync(archivePath, archive);

      return {
        archive_sha256: createHash('sha256').update(archive).digest('hex'),
        archive_url: `${url}packages/${name}/versions/${entry.version}.tar.gz`,
        published: '2026-11-19T00:00:00.000Z',
        pubspec: {
          environment: {
            sdk: entry.sdk ?? '^3.0.0',
            ...(entry.flutter ? { flutter: entry.flutter } : {}),
          },
          name,
          version: entry.version,
          ...(entry.dependencies ? { dependencies: entry.dependencies } : {}),
        },
        version: entry.version,
        ...(entry.retracted ? { retracted: true } : {}),
      };
    });
    const latest = listed.filter((entry) => !entry.retracted).at(-1) ?? listed.at(-1);
    const listing = path.join(folder, 'api', 'packages', name);

    mkdirSync(path.dirname(listing), { recursive: true });
    writeFileSync(listing, JSON.stringify({ latest, name, versions: listed }));
  }

  return {
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
    requests,
    url,
  };
}
