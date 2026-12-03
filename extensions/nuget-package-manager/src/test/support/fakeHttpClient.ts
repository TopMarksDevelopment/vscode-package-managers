import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
} from '../../extension/feeds/httpClient';

type Route = HttpResponse | Error | (() => HttpResponse | Error | Promise<HttpResponse | Error>);

/** Serves scripted responses by URL and records every request. */
export class FakeHttpClient implements HttpClient {
  public readonly requests: string[] = [];
  private readonly routes = new Map<string, Route>();

  public json(url: string, body: unknown, status = 200): this {
    this.routes.set(url, { body: new TextEncoder().encode(JSON.stringify(body)), status });
    return this;
  }

  public bytes(url: string, body: Uint8Array, status = 200): this {
    this.routes.set(url, { body, status });
    return this;
  }

  public status(url: string, status: number): this {
    this.routes.set(url, { body: new Uint8Array(), status });
    return this;
  }

  public route(url: string, route: Route): this {
    this.routes.set(url, route);
    return this;
  }

  public async get(url: string, options: HttpRequestOptions): Promise<HttpResponse> {
    this.requests.push(url);
    await new Promise((resolve) => setImmediate(resolve));
    options.signal?.throwIfAborted();
    const route = this.routes.get(url);
    const response = typeof route === 'function' ? await route() : route;

    if (response instanceof Error) {
      throw response;
    }

    return response ?? { body: new Uint8Array(), status: 404 };
  }

  public count(url: string): number {
    return this.requests.filter((request) => request === url).length;
  }
}
