import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

import {
  createHttpPatch,
  createNetPatch,
  createProxyResolver,
  createTlsPatch,
  LogLevel,
} from '@vscode/proxy-agent';
import type { ProxyAgentParams } from '@vscode/proxy-agent';

import type { ProxySupport } from '../../extension/proxySupport';

export const PROXY_SUPPORT_MODES: readonly ProxySupport[] = ['off', 'on', 'fallback', 'override'];

const quiet = {
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  trace: () => undefined,
  warn: () => undefined,
};

/**
 * Applies the real `@vscode/proxy-agent` to `http`, `https`, `net` and `tls` as VS Code's extension
 * host does in `src/vs/workbench/api/node/proxyResolver.ts` (read on `main`, 2026-11-21): one
 * `createProxyResolver` over the settings, and each module's patch merged into the module object in
 * place (`mergeModules`), so `node:http` gets it too. The settings are VS Code's defaults but for
 * `http.proxySupport` and `http.proxy`: `http.systemCertificates` on, its V2 off, no `http.noProxy`,
 * the host's proxy configuration in use. The system is asked for no proxy (`DIRECT`), and the
 * environment is empty, so a proxy is used only when `proxy` is given, as the `http.proxy` setting.
 *
 * Returns what undoes it.
 */
export function patchWithProxyAgent(mode: ProxySupport, proxy?: URL): () => void {
  const params: ProxyAgentParams = {
    addCertificatesV1: () => true,
    addCertificatesV2: () => false,
    env: {},
    getLogLevel: () => LogLevel.Off,
    getNoProxyConfig: () => [],
    getProxySupport: () => mode,
    getProxyURL: () => proxy?.href,
    isAdditionalFetchSupportEnabled: () => true,
    isUseHostProxyEnabled: () => true,
    isWebSocketPatchEnabled: () => true,
    loadAdditionalCertificates: () => Promise.resolve([]),
    loadSystemCertificatesFromNode: () => true,
    log: quiet,
    proxyResolveTelemetry: () => undefined,
    resolveProxy: () => Promise.resolve('DIRECT'),
  };
  const { resolveProxyWithRequest: resolve } = createProxyResolver(params);
  // The resolver starts a ten-minute telemetry timer on its first request and never unrefs it,
  // which VS Code's long-lived extension host does not notice and a test run would wait out. So
  // a timer of a minute or more started while it runs is unref'd; nothing else is changed.
  const resolveProxyWithRequest: typeof resolve = (...args) => {
    const original = globalThis.setTimeout;

    globalThis.setTimeout = ((handler: () => void, delay?: number) => {
      const timer = original(handler, delay);

      return (delay ?? 0) >= 60_000 ? timer.unref() : timer;
    }) as typeof setTimeout;

    try {
      resolve(...args);
    } finally {
      globalThis.setTimeout = original;
    }
  };
  const merged: [object, Record<string, unknown>][] = [];
  const merge = (module: object, patch: object): void => {
    const saved = Object.fromEntries(
      Object.keys(patch).map((key) => [key, (module as Record<string, unknown>)[key]]),
    );

    merged.push([module, saved]);
    Object.assign(module, patch);
  };

  merge(http, createHttpPatch(params, http, resolveProxyWithRequest));
  merge(https, createHttpPatch(params, https, resolveProxyWithRequest));
  merge(net, createNetPatch(params, net));
  merge(tls, createTlsPatch(params, tls));

  return () => {
    for (const [module, saved] of merged.reverse()) {
      Object.assign(module, saved);
    }
  };
}
