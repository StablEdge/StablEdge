/**
 * Proxy selection for HTTPS requests (pure functions, no I/O).
 *
 * - HTTPS_PROXY / https_proxy: an `http://[user:pass@]host[:port]` proxy that accepts CONNECT.
 *   A value without a scheme is read as http://.
 * - NO_PROXY / no_proxy: comma or space separated. `*` disables the proxy; `example.com`,
 *   `.example.com` and `*.example.com` all match the domain and its subdomains; an entry may
 *   carry `:port` (`[::1]:443` for IPv6). Matching ignores case. CIDR ranges are not supported.
 *
 * Plain http:// targets (development servers only) never use a proxy.
 */
import { LauncherError, EXIT_NETWORK } from "./errors.mjs";

export const PROXY_ENV_KEYS = Object.freeze(["HTTPS_PROXY", "https_proxy"]);
export const NO_PROXY_ENV_KEYS = Object.freeze(["NO_PROXY", "no_proxy"]);

const HTTPS_PROTOCOL = "https:";
const HTTP_PROTOCOL = "http:";
const DEFAULT_SCHEME = "http://";
const SCHEME_SEPARATOR = "://";
export const DEFAULT_HTTPS_PORT = 443;
export const DEFAULT_PROXY_PORT = 80;
const WILDCARD = "*";
const WILDCARD_PREFIX = "*.";
const DOT = ".";
const ENTRY_SEPARATOR = /[\s,]+/;
const BRACKETED_HOST = /^\[([^\]]+)\](?::(\d+))?$/;
const HOST_WITH_PORT = /^([^:]+):(\d+)$/;

function firstNonEmpty(env, keys) {
  for (const key of keys) {
    const value = env[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

/** Lowercase, drop IPv6 brackets and a trailing dot. */
export function normalizeHost(host) {
  let value = String(host ?? "")
    .trim()
    .toLowerCase();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  if (value.endsWith(DOT)) value = value.slice(0, -1);
  return value;
}

/**
 * Parse a NO_PROXY value.
 * @returns {Array<{ wildcard: true } | { host: string, port: number | null }>}
 */
export function parseNoProxy(value) {
  const entries = [];
  for (const raw of String(value ?? "").split(ENTRY_SEPARATOR)) {
    const item = raw.trim().toLowerCase();
    if (!item) continue;
    if (item === WILDCARD) {
      entries.push({ wildcard: true });
      continue;
    }
    entries.push(parseEntry(item));
  }
  return entries;
}

function parseEntry(item) {
  let host = item;
  let port = null;
  const bracketed = BRACKETED_HOST.exec(item);
  const withPort = HOST_WITH_PORT.exec(item);
  if (bracketed) {
    host = bracketed[1];
    port = bracketed[2] ? Number(bracketed[2]) : null;
  } else if (withPort) {
    host = withPort[1];
    port = Number(withPort[2]);
  }
  if (host.startsWith(WILDCARD_PREFIX)) host = host.slice(WILDCARD_PREFIX.length);
  if (host.startsWith(DOT)) host = host.slice(DOT.length);
  return { host: normalizeHost(host), port };
}

/**
 * Whether `hostname:port` bypasses the proxy.
 * @param {string} hostname
 * @param {number} port
 * @param {ReturnType<typeof parseNoProxy>} entries
 */
export function matchesNoProxy(hostname, port, entries) {
  const host = normalizeHost(hostname);
  return entries.some((entry) => {
    if (entry.wildcard) return true;
    if (entry.port !== null && entry.port !== Number(port)) return false;
    return host === entry.host || host.endsWith(`${DOT}${entry.host}`);
  });
}

/**
 * Parse a proxy value into `{ hostname, port, auth }`. Only http:// proxies are accepted.
 * @param {string} value
 */
export function parseProxy(value) {
  const withScheme = value.includes(SCHEME_SEPARATOR) ? value : `${DEFAULT_SCHEME}${value}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new LauncherError("proxyUnsupported", { proxy: redact(value) }, EXIT_NETWORK);
  }
  if (url.protocol !== HTTP_PROTOCOL || !url.hostname) {
    throw new LauncherError("proxyUnsupported", { proxy: redact(value) }, EXIT_NETWORK);
  }
  const auth = url.username
    ? `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`
    : null;
  return {
    hostname: normalizeHost(url.hostname),
    port: url.port ? Number(url.port) : DEFAULT_PROXY_PORT,
    auth,
  };
}

/** Proxy value with credentials removed, safe to print. */
export function redact(value) {
  try {
    const url = new URL(value.includes(SCHEME_SEPARATOR) ? value : `${DEFAULT_SCHEME}${value}`);
    url.username = "";
    url.password = "";
    return url.origin === "null" ? `${url.protocol}//${url.host}` : url.origin;
  } catch {
    return WILDCARD;
  }
}

/**
 * Proxy to use for `target`, or null for a direct connection.
 * @param {URL} target
 * @param {Record<string, string | undefined>} env
 */
export function proxyFor(target, env) {
  if (target.protocol !== HTTPS_PROTOCOL) return null;
  const value = firstNonEmpty(env, PROXY_ENV_KEYS);
  if (!value) return null;
  const port = target.port ? Number(target.port) : DEFAULT_HTTPS_PORT;
  const noProxy = parseNoProxy(firstNonEmpty(env, NO_PROXY_ENV_KEYS));
  if (matchesNoProxy(target.hostname, port, noProxy)) return null;
  return parseProxy(value);
}
