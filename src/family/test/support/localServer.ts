import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  readonly authorization: string | undefined;
  readonly url: string;
}

export interface LocalServer {
  readonly close: () => Promise<void>;
  /** `127.0.0.1:port`, which is what `auth.json` names for a server on this machine. */
  readonly host: string;
  readonly origin: string;
  readonly requests: RecordedRequest[];
}

/** Starts a server on this machine, so the network is never needed to prove what is sent where. */
export async function serve(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
  hostname = '127.0.0.1',
): Promise<LocalServer> {
  const requests: RecordedRequest[] = [];
  const server: Server = createServer((request, response) => {
    requests.push({ authorization: request.headers.authorization, url: request.url ?? '' });
    handler(request, response);
  });

  await new Promise<void>((resolve) => server.listen(0, hostname, resolve));
  const { port } = server.address() as AddressInfo;

  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
    host: `${hostname}:${String(port)}`,
    origin: `http://${hostname}:${String(port)}`,
    requests,
  };
}

export function json(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}
