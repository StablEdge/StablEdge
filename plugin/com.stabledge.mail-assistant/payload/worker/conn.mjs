// Buffered socket reader shared by the IMAP and SMTP clients. Supports in-place STARTTLS upgrade.
import net from "node:net";
import tls from "node:tls";
import { MailError, toMailError } from "./errors.mjs";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export function assertEndpoint(endpoint, label) {
  const host = String(endpoint?.host ?? "").trim();
  const port = Number(endpoint?.port);
  if (!host || /[\s/\\]/.test(host)) throw new MailError("MAIL_INVALID_INPUT", `${label} host`);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new MailError("MAIL_INVALID_INPUT", `${label} port`);
  const secure = endpoint.secure;
  if (!["tls", "starttls", "none"].includes(secure)) throw new MailError("MAIL_INVALID_INPUT", `${label} security`);
  if (secure === "none" && !LOOPBACK.has(host.toLowerCase())) {
    throw new MailError("MAIL_INSECURE_REFUSED", `${label}: plaintext is only allowed for localhost`);
  }
  return { host, port, secure };
}

export class Connection {
  constructor(host, timeoutMs) {
    this.host = host;
    this.timeoutMs = timeoutMs;
    this.buffer = Buffer.alloc(0);
    this.waiter = null;
    this.failure = null;
    this.socket = null;
    this.onData = (chunk) => {
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      this.wake();
    };
    this.onError = (error) => {
      this.failure = toMailError(error, "MAIL_CONNECT_FAILED");
      this.wake();
    };
    this.onClose = () => {
      this.failure ??= new MailError("MAIL_CONNECTION_CLOSED", this.host);
      this.wake();
    };
  }

  static open({ host, port, secure }, timeoutMs) {
    const conn = new Connection(host, timeoutMs);
    return new Promise((resolve, reject) => {
      const socket = secure === "tls"
        ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host })
        : net.connect({ host, port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new MailError("MAIL_TIMEOUT", `connect ${host}:${port}`));
      }, timeoutMs);
      socket.once(secure === "tls" ? "secureConnect" : "connect", () => {
        clearTimeout(timer);
        socket.removeAllListeners("error");
        conn.attach(socket);
        resolve(conn);
      });
      socket.once("error", (error) => {
        clearTimeout(timer);
        socket.destroy();
        reject(toMailError(error, "MAIL_CONNECT_FAILED"));
      });
    });
  }

  attach(socket) {
    this.socket = socket;
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
  }

  upgradeTls() {
    const plain = this.socket;
    plain.removeListener("data", this.onData);
    plain.removeListener("error", this.onError);
    plain.removeListener("close", this.onClose);
    this.buffer = Buffer.alloc(0);
    return new Promise((resolve, reject) => {
      const secure = tls.connect({ socket: plain, servername: net.isIP(this.host) ? undefined : this.host });
      const timer = setTimeout(() => {
        secure.destroy();
        reject(new MailError("MAIL_TIMEOUT", "starttls"));
      }, this.timeoutMs);
      secure.once("secureConnect", () => {
        clearTimeout(timer);
        secure.removeAllListeners("error");
        this.attach(secure);
        resolve();
      });
      secure.once("error", (error) => {
        clearTimeout(timer);
        secure.destroy();
        reject(toMailError(error, "MAIL_TLS_FAILED"));
      });
    });
  }

  get encrypted() {
    return Boolean(this.socket?.encrypted);
  }

  wake() {
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.();
  }

  waitData() {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        this.failure = new MailError("MAIL_TIMEOUT", `no response from ${this.host}`);
        this.socket?.destroy();
        reject(this.failure);
      }, this.timeoutMs);
      this.waiter = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  async readLine() {
    for (;;) {
      const index = this.buffer.indexOf("\r\n");
      if (index !== -1) {
        const line = this.buffer.subarray(0, index).toString("utf8");
        this.buffer = this.buffer.subarray(index + 2);
        return line;
      }
      if (this.buffer.length > 8 * 1024 * 1024) throw new MailError("MAIL_PROTOCOL_ERROR", "line too long");
      if (this.failure) throw this.failure;
      await this.waitData();
    }
  }

  async readBytes(count) {
    while (this.buffer.length < count) {
      if (this.failure) throw this.failure;
      await this.waitData();
    }
    const data = Buffer.from(this.buffer.subarray(0, count));
    this.buffer = this.buffer.subarray(count);
    return data;
  }

  write(data) {
    if (this.failure) throw this.failure;
    this.socket.write(data);
  }

  close() {
    try {
      this.socket?.destroy();
    } catch {
      // already closed
    }
  }
}
