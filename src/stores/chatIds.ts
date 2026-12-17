import { THREAD_ID_PREFIX } from "./chatActions/threadConstants";

let chatIdCounter = 0;

export function createChatScopedId(prefix: string): string {
  chatIdCounter = (chatIdCounter % Number.MAX_SAFE_INTEGER) + 1;
  const randomPart = globalThis.crypto?.randomUUID?.() ?? "no-crypto";
  return `${prefix}-${Date.now().toString(36)}-${chatIdCounter.toString(36)}-${randomPart}`;
}

/** 随机部分的字节数：16 字节 = 32 位小写 hex，与宿主建对话的 `thread-<uuid simple>` 同形。 */
const THREAD_ID_RANDOM_BYTES = 16;
const HEX_RADIX = 16;
const HEX_BYTE_WIDTH = 2;
const BYTE_RANGE = 256;

function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  const crypto = globalThis.crypto;
  if (crypto?.getRandomValues) {
    crypto.getRandomValues(buffer);
  } else {
    // 只在没有 Web Crypto 的环境（个别测试桩）里走到；WebView 里总有 crypto。
    for (let i = 0; i < bytes; i += 1) buffer[i] = Math.floor(Math.random() * BYTE_RANGE);
  }
  const hex = Array.from(buffer, (byte) => byte.toString(HEX_RADIX).padStart(HEX_BYTE_WIDTH, "0"));
  return hex.join("");
}

/**
 * 新对话 id：`thread-` + 32 位随机 hex。宿主 `thread_create` 遇到同 id 会直接返回已有对话，
 * 所以不能再用毫秒时间戳（同一毫秒里建两条就撞号）。字符集只有字母数字与 `-`、长度 39，
 * 满足宿主各处对 thread_id 的校验（非空、≤128、`[A-Za-z0-9_-]`）。
 */
export function createThreadId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  const random = uuid ? uuid.replaceAll("-", "") : randomHex(THREAD_ID_RANDOM_BYTES);
  return `${THREAD_ID_PREFIX}${random}`;
}
