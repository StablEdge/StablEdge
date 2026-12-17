/**
 * Launcher errors carry a message key (see messages.mjs) instead of text, so every
 * user-facing sentence lives in one place and is printed in the user's language.
 */

/** Exit codes of the launcher itself (the runtime's own exit code is passed through as-is). */
export const EXIT_OK = 0;
export const EXIT_FAILURE = 1;
export const EXIT_UNSUPPORTED_PLATFORM = 3;
export const EXIT_NETWORK = 4;
export const EXIT_VERIFY = 5;
export const EXIT_INSTALL = 6;

export class LauncherError extends Error {
  /**
   * @param {string} key message key in messages.mjs
   * @param {Record<string, string | number>} [params] placeholders for the message
   * @param {number} [exitCode]
   */
  constructor(key, params = {}, exitCode = EXIT_FAILURE) {
    super(key);
    this.name = "LauncherError";
    this.key = key;
    this.params = params;
    this.exitCode = exitCode;
  }
}

/**
 * A transport-level failure (DNS, TCP, TLS, proxy, timeout). The installer treats it as
 * "try the next server"; HTTP answers from a server are never wrapped in this.
 */
export class NetworkError extends Error {
  /**
   * @param {string} detail short reason without any URL (signed URLs carry credentials)
   * @param {{ proxy?: boolean }} [options]
   */
  constructor(detail, { proxy = false } = {}) {
    super(detail);
    this.name = "NetworkError";
    this.detail = detail;
    this.proxy = proxy;
  }
}

export const isLauncherError = (error) => error instanceof LauncherError;
export const isNetworkError = (error) => error instanceof NetworkError;

/** Short, URL-free description of a low-level error for the message placeholders. */
export function errorDetail(error) {
  if (!error) return "unknown";
  if (isNetworkError(error)) return error.detail;
  return error.code || error.message || String(error);
}
