import { maskAddresses } from './sourcePlace';

/**
 * `Authorization: Bearer <token>` and its forms in a log, a config dump or a JSON body. The value is
 * everything up to a space, quote, comma or semicolon, after an optional scheme word.
 */
const AUTHORIZATION =
  /\b(authorization["']?\s{0,4}[=:]\s{0,4})(?:(?:bearer|basic|token|digest)\s+)?[^\s"',;]+/giu;
const BEARER = /\bbearer\s{1,4}[A-Za-z0-9._~+/=-]{8,}/giu;
/** `_authToken=…`, `password: …`, `"access_token":"…"`: a name that holds a secret, then its value. */
const SECRET_ASSIGNMENT =
  /\b(_authToken|_auth|_password|password|passwd|access_token|refresh_token|api[-_]?key|client_secret|secret|token)(["']?\s{0,4}[=:]\s{0,4})("[^"\n]*"|'[^'\n]*'|[^\s"',;]+)/giu;

/**
 * What a package manager printed, for the output channel: each address reduced to its host, since a
 * user name, a password, a token in a path or a query can all be in one, and the value of anything
 * that looks like a token, a password or an authorization header hidden. The channel is the only
 * record of what a command did, so the rest of the text is left exactly as the tool wrote it. Every
 * pattern here is a single pass with bounded repeats, because the text is a repository's to shape.
 */
export function filterToolOutput(text: string): string {
  return maskAddresses(text)
    .replace(AUTHORIZATION, '$1***')
    .replace(BEARER, 'Bearer ***')
    .replace(SECRET_ASSIGNMENT, '$1$2***');
}
