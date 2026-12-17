/**
 * Minimal HTTP(S) GET with CONNECT-proxy support, using only node:http / node:https / node:tls.
 *
 * Through a proxy: `http.request({ method: "CONNECT" })` opens a tunnel to host:port, then TLS
 * runs over that socket (certificate and hostname are verified as usual). Errors never contain
 * the URL: signed download URLs carry credentials in their query string.
 */
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

import { errorDetail, isLauncherError, NetworkError } from "./errors.mjs";
import { DEFAULT_HTTPS_PORT, proxyFor } from "./proxy.mjs";

export const MAX_REDIRECTS = 5;
export const JSON_TIMEOUT_MS = 15_000;
export const MAX_JSON_BYTES = 1024 * 1024;
const HTTPS_PROTOCOL = "https:";
const HTTP_OK_MIN = 200;
const HTTP_OK_MAX = 299;
const HTTP_TUNNEL_OK = 200;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_HTTP_PORT = 80;
const IPV6_BRACKETS = /^\[|\]$/g;
const PROXY_AUTH_HEADER = "Proxy-Authorization";
const BASIC_PREFIX = "Basic ";
const USER_AGENT = "stabledge-npm-launcher";
const ACCEPT_JSON = "application/json";
const TIMEOUT_DETAIL = "timeout";
const TOO_MANY_REDIRECTS = "too many redirects";
const INSECURE_REDIRECT = "redirect from https to http refused";
const BAD_JSON = "invalid JSON";
const BODY_TOO_LARGE = "response too large";

export const isSuccess = (status) => status >= HTTP_OK_MIN && status <= HTTP_OK_MAX;

/** Open a CONNECT tunnel through `proxy` to `host:port`; resolves with the raw socket. */
function openTunnel(proxy, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const authority = net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
    const headers = { Host: authority };
    if (proxy.auth)
      headers[PROXY_AUTH_HEADER] = `${BASIC_PREFIX}${Buffer.from(proxy.auth).toString("base64")}`;
    const request = http.request({
      host: proxy.hostname,
      port: proxy.port,
      method: "CONNECT",
      path: authority,
      headers,
    });
    const timer = setTimeout(() => request.destroy(new Error(TIMEOUT_DETAIL)), timeoutMs);
    request.once("connect", (response, socket) => {
      clearTimeout(timer);
      if (response.statusCode === HTTP_TUNNEL_OK) {
        resolve(socket);
        return;
      }
      socket.destroy();
      reject(new NetworkError(`proxy HTTP ${response.statusCode}`, { proxy: true }));
    });
    request.once("error", (error) => {
      clearTimeout(timer);
      reject(new NetworkError(error.code || error.message, { proxy: true }));
    });
    request.end();
  });
}

/**
 * One GET without following redirects. Resolves with the response once headers arrive.
 * `timeoutMs` bounds connect + headers; `idleTimeoutMs` (optional) bounds silence afterwards.
 */
async function getOnce(url, { env, timeoutMs, idleTimeoutMs, headers }) {
  const secure = url.protocol === HTTPS_PROTOCOL;
  const port = url.port ? Number(url.port) : secure ? DEFAULT_HTTPS_PORT : DEFAULT_HTTP_PORT;
  const hostname = url.hostname.replace(IPV6_BRACKETS, "");
  const proxy = proxyFor(url, env);
  const tunnel = proxy ? await openTunnel(proxy, hostname, port, timeoutMs) : null;
  const options = {
    method: "GET",
    host: hostname,
    port,
    path: `${url.pathname}${url.search}`,
    headers: { "User-Agent": USER_AGENT, ...headers },
  };
  if (tunnel) {
    const servername = net.isIP(hostname) ? undefined : hostname;
    options.createConnection = () => tls.connect({ socket: tunnel, host: hostname, servername });
  }
  const transport = secure ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(options);
    const timer = setTimeout(() => request.destroy(new Error(TIMEOUT_DETAIL)), timeoutMs);
    request.once("response", (response) => {
      clearTimeout(timer);
      if (idleTimeoutMs) {
        response.setTimeout(idleTimeoutMs, () =>
          response.destroy(new NetworkError(TIMEOUT_DETAIL)),
        );
      }
      resolve(response);
    });
    request.once("error", (error) => {
      clearTimeout(timer);
      reject(new NetworkError(error.code || error.message, { proxy: Boolean(tunnel) }));
    });
    request.end();
  });
}

/**
 * GET with redirects (https -> http downgrades are refused).
 * @param {string} rawUrl
 * @param {{ env: object, timeoutMs: number, idleTimeoutMs?: number, headers?: object }} options
 * @returns {Promise<import("node:http").IncomingMessage>}
 */
export async function get(rawUrl, options) {
  let url = new URL(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await getOnce(url, options);
    const location = response.headers.location;
    if (!REDIRECT_STATUSES.has(response.statusCode) || !location) return response;
    response.resume();
    const next = new URL(location, url);
    if (url.protocol === HTTPS_PROTOCOL && next.protocol !== HTTPS_PROTOCOL) {
      throw new NetworkError(INSECURE_REDIRECT);
    }
    url = next;
  }
  throw new NetworkError(TOO_MANY_REDIRECTS);
}

/** Read a whole (small) body as text, bounded by MAX_JSON_BYTES. */
function readBody(response) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    response.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) {
        response.destroy(new NetworkError(BODY_TOO_LARGE));
        return;
      }
      chunks.push(chunk);
    });
    response.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    response.once("error", (error) =>
      reject(new NetworkError(error.detail || error.code || error.message)),
    );
  });
}

/**
 * GET a small text document (at most MAX_JSON_BYTES). Any HTTP status resolves.
 * @returns {Promise<{ status: number, text: string, headers: object }>}
 */
export async function getText(url, { env, timeoutMs = JSON_TIMEOUT_MS, headers }) {
  const response = await get(url, { env, timeoutMs, headers });
  const text = await readBody(response);
  return { status: response.statusCode, text, headers: response.headers };
}

/**
 * GET a JSON document. Any HTTP status resolves; `body` is null when it is not JSON.
 * @returns {Promise<{ status: number, body: unknown, headers: object }>}
 */
export async function getJson(url, { env, timeoutMs = JSON_TIMEOUT_MS }) {
  const response = await get(url, { env, timeoutMs, headers: { Accept: ACCEPT_JSON } });
  const text = await readBody(response);
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    if (isSuccess(response.statusCode)) throw new NetworkError(BAD_JSON);
  }
  return { status: response.statusCode, body, headers: response.headers };
}

/**
 * Whether `url` answers 2xx within `timeoutMs`. Transport failures are reported back (not
 * thrown) so the caller can tell "proxy broken" from "server down"; a bad proxy setting
 * (LauncherError) is thrown because no server can work with it.
 * @returns {Promise<{ ok: boolean, error: NetworkError | null }>}
 */
export async function probe(url, { env, timeoutMs }) {
  try {
    const response = await get(url, { env, timeoutMs });
    response.resume();
    return { ok: isSuccess(response.statusCode), error: null };
  } catch (error) {
    if (isLauncherError(error)) throw error;
    const failure = error instanceof NetworkError ? error : new NetworkError(errorDetail(error));
    return { ok: false, error: failure };
  }
}
