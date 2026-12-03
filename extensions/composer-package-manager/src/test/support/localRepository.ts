import type { IncomingMessage, ServerResponse } from 'node:http';

import { json } from '../../../../../src/family/test/support/localServer';

export { json, serve } from '../../../../../src/family/test/support/localServer';
export type {
  LocalServer,
  RecordedRequest,
} from '../../../../../src/family/test/support/localServer';

/** What Composer's v2 protocol serves for a package: one list, minified, newest first. */
export function metadata(name: string, versions: readonly string[]): unknown {
  return {
    minified: 'composer/2.0',
    packages: {
      [name]: versions.map((version) => ({
        name,
        type: 'library',
        version,
        version_normalized: `${version}.0`,
      })),
    },
  };
}

export interface RepositoryOptions {
  /** The header every request must carry; any other is answered 401. */
  readonly authorization?: string;
  readonly packages: Readonly<Record<string, readonly string[]>>;
}

/** A `composer` repository that serves `packages.json` and the metadata of each package it has. */
export function composerRepository(options: RepositoryOptions) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    if (options.authorization && request.headers.authorization !== options.authorization) {
      response.writeHead(401, { 'www-authenticate': 'Basic realm="private"' });
      response.end('Unauthorized');
      return;
    }

    const url = request.url ?? '';

    if (url === '/packages.json') {
      json(response, { 'metadata-url': '/p2/%package%.json' });
      return;
    }

    const name = /^\/p2\/(.+)\.json$/u.exec(url)?.[1];
    const versions = name === undefined ? undefined : options.packages[name];

    if (name && versions) {
      json(response, metadata(name, versions));
    } else {
      response.writeHead(404);
      response.end();
    }
  };
}
