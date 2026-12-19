/**
 * register-release 的联网部分：带令牌的接口调用，和不带令牌的大文件直传。
 * 只管收发，不判断业务上的对错；状态码和返回内容原样交给调用方。
 */
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream/promises";

const API_TIMEOUT_MS = 60_000;
/** 直传时这么久一个字节都没动就算断了。不设总时限：几百 MB 的包在慢线路上要传多久说不准。 */
const UPLOAD_IDLE_TIMEOUT_MS = 120_000;
const RESPONSE_TEXT_LIMIT = 2000;
const SUCCESS_MIN = 200;
const SUCCESS_MAX = 299;
const SECURE_PROTOCOL = "https:";

export const isSuccess = (status) => status >= SUCCESS_MIN && status <= SUCCESS_MAX;

/** 调一次管理接口。返回 { status, json, text }；返回的不是 JSON 时 json 为 null。 */
export async function callApi({ method, url, token, body }) {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    // 不跟着跳转走：跳到别的主机时令牌会被一起带过去。
    redirect: "error",
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // 不是 JSON（比如网关自己的错误页）：调用方按文本报。
  }
  return { status: response.status, json, text };
}

/**
 * 把一个文件直传到给定地址。返回 { status, text }。不带令牌：地址本身就是凭据。
 * onProgress(已发出的字节数) 可选。
 */
export function uploadFile({ method, url, file, sizeBytes, headers, onProgress }) {
  const target = new URL(url);
  const client = target.protocol === SECURE_PROTOCOL ? https : http;
  return new Promise((resolve, reject) => {
    const request = client.request(target, {
      method,
      // 长度明着给：不给的话会按分块传输发，签名直传的存储不收。
      headers: { ...headers, "Content-Length": String(sizeBytes) },
    });
    request.setTimeout(UPLOAD_IDLE_TIMEOUT_MS, () => {
      const seconds = UPLOAD_IDLE_TIMEOUT_MS / 1000;
      request.destroy(new Error(`${seconds} 秒没有任何进展`));
    });
    request.on("response", (response) => {
      const chunks = [];
      let kept = 0;
      response.on("data", (chunk) => {
        if (kept >= RESPONSE_TEXT_LIMIT) return;
        chunks.push(chunk);
        kept += chunk.length;
      });
      response.on("error", reject);
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf-8").slice(0, RESPONSE_TEXT_LIMIT);
        resolve({ status: response.statusCode, text });
      });
    });
    const source = fs.createReadStream(file);
    let sent = 0;
    source.on("data", (chunk) => {
      sent += chunk.length;
      onProgress?.(sent);
    });
    pipeline(source, request).catch(reject);
  });
}
