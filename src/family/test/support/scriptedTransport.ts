import { Readable } from 'node:stream';

import { mayLeadTo, placeOfHost } from '../../extension/localHosts';
import type { AddressPlace } from '../../extension/localHosts';
import { AddressRefusedError } from '../../extension/transport';
import type { SendOptions, Sent, Transport } from '../../extension/transport';

export interface ScriptedAnswer {
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly status: number;
}

export interface ScriptedRequest {
  readonly options: SendOptions;
  readonly url: string;
}

/**
 * A transport that answers each address from a table and records what was sent, so a client's
 * redirect rules can be tested against hosts that are not this machine. It refuses an address that
 * is nearer than a request may reach, as the real one does before sending anything: by the host as
 * written, or by `resolves`, which stands for what a name resolves to (elsewhere unless listed).
 */
export function scriptedTransport(
  table: Readonly<Record<string, ScriptedAnswer | (() => ScriptedAnswer)>>,
  resolves: Readonly<Record<string, AddressPlace>> = {},
): Transport & { readonly requests: ScriptedRequest[] } {
  const requests: ScriptedRequest[] = [];
  const transport: Transport = (url, options) => {
    const hostname = new URL(url).hostname;
    const place = placeOfHost(hostname) ?? resolves[hostname] ?? 'elsewhere';

    if (!mayLeadTo(options.nearest ?? 'thisMachine', place)) {
      return Promise.reject(new AddressRefusedError(place));
    }

    requests.push({ options, url });
    const entry = table[url];
    const answer = typeof entry === 'function' ? entry() : (entry ?? { status: 599 });
    const headers = Object.fromEntries(
      Object.entries(answer.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
    );
    const body = Readable.from(
      answer.body === undefined ? [] : [new TextEncoder().encode(answer.body)],
    );
    const sent: Sent = {
      body,
      cancel: () => body.destroy(),
      header: (name) => headers[name.toLowerCase()],
      // As the real transport says: a name is never more than a private network.
      place: placeOfHost(hostname) ?? (place === 'thisMachine' ? 'privateNetwork' : place),
      status: answer.status,
    };

    return Promise.resolve(sent);
  };

  return Object.assign(transport, { requests });
}

export const redirectTo =
  (location: string, status = 302): (() => ScriptedAnswer) =>
  () => ({ headers: { location }, status });

export const jsonAnswer = (value: unknown, status = 200): ScriptedAnswer => ({
  body: JSON.stringify(value),
  headers: { 'content-type': 'application/json' },
  status,
});
