// Me 终端版端到端自检的桥客户端（scripts/check-me-tui-e2e.mjs）：读桥文件、连回环端口、按行收发 JSON。
//
// 线上格式同终端客户端（tui/src/bridge.rs、tui/src/handshake.rs）：请求 `{id, method, params}` 一行一个；
// 应答 `{id, result}` 或 `{id, error:{code, message}}`；没有 id 的是推送，跳过。`hello` 带桥文件里的 token
// 和客户端协议版本（从 tui/src/protocol.rs 读，不另写一份）。

import fs from "node:fs";
import net from "node:net";
import path from "node:path";

/** 桥文件名、格式版本（同 tui/src/protocol.rs 的 BRIDGE_FILE、BRIDGE_FILE_VERSION）。 */
export const BRIDGE_FILE = "tui-bridge.json";
export const BRIDGE_FILE_VERSION = 1;
/** 宿主自检模式的参数与隔离根前缀（同 src-tauri/storage-locator/src/self_check.rs）。 */
export const SELF_CHECK_HOST_ARG = "--tui-self-check";
export const SELF_CHECK_DIR_PREFIX = "stabledge-tui-self-check-";

/** 隔离根下宿主写桥文件的位置（同 storage-locator `bridge_file_in`）。 */
export const bridgeFileIn = (root, dataDir) => path.join(root, dataDir, BRIDGE_FILE);

/** 从 tui/src/protocol.rs 读客户端协议版本。 */
export function clientProtocolVersion(repo) {
  const text = fs.readFileSync(path.join(repo, "tui", "src", "protocol.rs"), "utf8");
  const match = /pub const PROTOCOL_VERSION: &str = "([^"]+)";/.exec(text);
  if (!match) throw new Error("tui/src/protocol.rs 里没找到 PROTOCOL_VERSION");
  return match[1];
}

/** 读桥文件；还没写出、写到一半或版本不对时返回 null。 */
export function readBridgeFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed?.version === BRIDGE_FILE_VERSION && Number.isInteger(parsed.port) ? parsed : null;
  } catch {
    return null;
  }
}

/** 桥调用失败：带宿主给的错误码。 */
export class BridgeError extends Error {
  constructor(method, error) {
    super(`${method} 失败：${error?.code ?? "?"} ${error?.message ?? ""}`.trim());
    this.code = error?.code ?? "";
  }
}

/** 一条桥连接。`call(method, params, timeoutMs)` 返回 result，出错抛 BridgeError。 */
export class BridgeClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = "";
    this.closed = false;
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => this.#onData(chunk));
    const fail = (why) => {
      this.closed = true;
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error(`桥连接断了：${why}`));
      }
      this.pending.clear();
    };
    socket.on("close", () => fail("close"));
    socket.on("error", (error) => fail(error.message));
  }

  static connect(port, timeoutMs = 2000) {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host: "127.0.0.1", port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("连桥超时"));
      }, timeoutMs);
      socket.once("connect", () => {
        clearTimeout(timer);
        resolve(new BridgeClient(socket));
      });
      socket.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  #onData(chunk) {
    this.buffer += chunk;
    let at;
    while ((at = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, at).trim();
      this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        continue;
      }
      const waiter = Number.isInteger(frame?.id) ? this.pending.get(frame.id) : undefined;
      if (!waiter) continue; // 推送帧或别人的应答
      this.pending.delete(frame.id);
      clearTimeout(waiter.timer);
      if (frame.error) waiter.reject(new BridgeError(waiter.method, frame.error));
      else waiter.resolve(frame.result ?? null);
    }
  }

  call(method, params = {}, timeoutMs = 15_000, id = this.nextId++) {
    if (this.closed) return Promise.reject(new Error(`桥连接已断，没法调 ${method}`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 等应答超时（${timeoutMs} ms）`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  /** 握手：id 固定 0（同终端客户端）。 */
  hello(token, protocolVersion) {
    return this.call("hello", { token, client_protocol_version: protocolVersion }, 10_000, 0);
  }

  close() {
    this.closed = true;
    this.socket.destroy();
  }
}

/** 核心配置接口代调（`me.config.request`）：非 2xx 抛错，回核心的 body。 */
export async function config(client, method, route, { query, body } = {}) {
  const params = { method, path: route };
  if (query) params.query = query;
  if (body !== undefined) params.body = body;
  const reply = await client.call("me.config.request", params, 30_000);
  const status = Number(reply?.status ?? 0);
  if (status < 200 || status >= 300) {
    const detail =
      typeof reply?.body === "string" ? reply.body : JSON.stringify(reply?.body ?? null);
    const error = new Error(`${method} ${route} → ${status}：${detail.slice(0, 300)}`);
    error.status = status;
    throw error;
  }
  return reply?.body ?? null;
}

/** hello 的结果够不够当 Me 终端版的宿主（同 tui/src/handshake.rs `serves_me_terminal`）。 */
export function servesMeTerminal(hello) {
  const noLogin = hello?.flavor?.caps?.account_login === false;
  const caps = hello?.host?.capabilities;
  return noLogin && Array.isArray(caps) && caps.includes("me.models");
}
