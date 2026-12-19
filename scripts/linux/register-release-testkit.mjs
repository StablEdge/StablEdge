/**
 * register-release 的测试用具：一个假后端、假令牌、临时生成的更新密钥。只给测试用，不进任何正式流程。
 * 真后端的接口还没法在测试里调，所以这里照它的路径和返回格式搭一个，把脚本从头到尾跑通。
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";

import { ADMIN_UPDATES_PATH } from "./register-release-core.mjs";

export const RELEASE_ID = "11111111-1111-4111-8111-111111111111";
/** 假后端给的上传地址里带的「临时签名」：测试用它查日志和进度文件里有没有漏出去。 */
export const UPLOAD_SECRET = "Signature=do-not-log";

/**
 * 一份不是发布公钥的 GPG 公钥文件：格式对、算得出指纹，但指纹对不上。正文是编的，不是真密钥。
 * 包头 0x99 是「旧格式、公钥包、两字节长度」。
 */
export const OTHER_GPG_PUBLIC_KEY = (() => {
  const body = Buffer.from([4, 1, 2, 3, 4, 1, 0, 8, 0xff, 0, 17, 1, 0, 1]);
  const packet = Buffer.concat([Buffer.from([0x99, 0, body.length]), body]);
  const lines = ["-----BEGIN PGP PUBLIC KEY BLOCK-----", "", packet.toString("base64")];
  return [...lines, "-----END PGP PUBLIC KEY BLOCK-----", ""].join("\n");
})();

const KEY_ID = Buffer.from("0123456789abcdef", "hex");
const TRUSTED_COMMENT = "timestamp:1763100000\tfile:test";
const MS_PER_SECOND = 1000;
const b64 = (text) => Buffer.from(text, "utf8").toString("base64");

/** 一个还剩 secondsLeft 秒的管理员令牌；签名那一段是假的，脚本本来就不验。 */
export function adminToken(secondsLeft) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const exp = Math.floor(Date.now() / MS_PER_SECOND) + secondsLeft;
  return `${encode({ alg: "HS256" })}.${encode({ exp, scope: "admin" })}.signature`;
}

/** 临时的更新密钥。pubkey 的形态和 STABLEDGE_UPDATER_PUBKEY 一样。 */
export function updaterKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const line = Buffer.concat([Buffer.from("Ed"), KEY_ID, raw]).toString("base64");
  return { privateKey, pubkey: b64(`untrusted comment: minisign public key: TEST\n${line}\n`) };
}

/** 和打包工具出的 .sig 同一种形态：预哈希的 minisign 四行文本，再整体 base64。 */
export function updaterSignature(data, privateKey) {
  const signature = sign(null, createHash("blake2b512").update(data).digest(), privateKey);
  const signed = Buffer.concat([signature, Buffer.from(TRUSTED_COMMENT, "utf8")]);
  const first = Buffer.concat([Buffer.from("ED"), KEY_ID, signature]).toString("base64");
  return b64(
    `untrusted comment: signature from tauri secret key\n${first}\n` +
      `trusted comment: ${TRUSTED_COMMENT}\n${sign(null, signed, privateKey).toString("base64")}\n`,
  );
}

function reply(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function respond(backend, req, res, raw) {
  const url = new URL(req.url, backend.url);
  const isJson = req.method === "POST" && raw.length > 0;
  const body = isJson ? JSON.parse(raw.toString("utf-8")) : null;
  const auth = req.headers.authorization ?? null;
  backend.requests.push({ method: req.method, path: url.pathname, body, auth });
  if (req.method === "PUT") {
    backend.uploads.set(url.pathname, { bytes: raw, headers: req.headers });
    return reply(res, 200, {});
  }
  const route = `${req.method} ${url.pathname.replace(ADMIN_UPDATES_PATH, "")}`;
  if (route === "POST ") {
    if (backend.release) return reply(res, 409, { code: "release_exists", message: "exists" });
    backend.release = { id: RELEASE_ID, ...body, status: "draft", artifacts: [] };
    return reply(res, 200, backend.release);
  }
  if (route === "GET ") {
    const wanted = url.searchParams.get("status");
    const items = [backend.release].filter((item) => item && item.status === wanted);
    return reply(res, 200, { items, total: items.length, limit: 100, offset: 0 });
  }
  if (route === `GET /${RELEASE_ID}`) return reply(res, 200, backend.release);
  if (route === `POST /${RELEASE_ID}/artifacts/upload-url`) {
    return reply(res, 200, {
      object_key: `linux/${body.filename}`,
      upload_url: `${backend.url}/bucket/${body.filename}?${UPLOAD_SECRET}`,
      expires_at: "2030-01-01T00:00:00Z",
      method: "PUT",
      required_headers: { "Content-Type": body.content_type },
    });
  }
  if (route === `POST /${RELEASE_ID}/artifacts`) {
    if (backend.rejectRegister > 0) {
      backend.rejectRegister -= 1;
      return reply(res, 401, { code: "desktop_admin_unauthorized", message: "expired" });
    }
    // 照后端的规矩：terminal 行不收 signature。
    const terminal = body.role === "terminal";
    if (terminal && "signature" in body) {
      return reply(res, 422, { code: "validation_error", message: "terminal has no signature" });
    }
    const id = `artifact-${terminal ? "terminal-" : ""}${body.installer_kind}`;
    const artifact = { id, ...body, verify_status: "pending" };
    backend.release.artifacts.push(artifact);
    return reply(res, 200, artifact);
  }
  return reply(res, 404, { code: "release_not_found", message: route });
}

/**
 * 起一个只听本机回环地址的假后端，测试结束时自动关掉。返回的对象上：
 *   url、requests（收到的每个请求）、uploads（直传上来的文件，按路径）、release（那一条发布记录）。
 * existing：一开始就有的发布记录。rejectRegister：登记接口先拒绝这么多次（401），演「令牌中途过期」。
 */
export async function startBackend(t, { existing = null, rejectRegister = 0 } = {}) {
  const backend = { requests: [], uploads: new Map(), release: existing, rejectRegister };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => respond(backend, req, res, Buffer.concat(chunks)));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  backend.url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    // 连接是保持着的：不先断开，关闭会一直等到它们自己超时。
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return backend;
}

/** 假后端收到的请求里，方法和路径结尾对得上的那些。 */
export const sent = (backend, method, suffix) =>
  backend.requests.filter((request) => request.method === method && request.path.endsWith(suffix));
