import type { Finding } from './osvRecords';

/**
 * What the advisory check found for one package at one version. `incomplete` is an answer that
 * cannot be taken as the whole (see `OsvAnswer`), and `failed` a request that went wrong: neither is
 * ever read as "no vulnerabilities".
 */
export type AuditResult =
  | {
      readonly findings: readonly Finding[];
      readonly status: 'checked';
      readonly unreadable: readonly string[];
    }
  | { readonly message: string; readonly status: 'failed' }
  | { readonly status: 'incomplete' };

/** An advisory is about a version of a package, so a result is kept by both. */
export function auditKey(name: string, version: string): string {
  return `${name}@${version}`;
}
