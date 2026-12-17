/* 暂停令牌：只在 Worker 内存里（进程退出即失效），不落盘、不写日志。比较用 timingSafeEqual。 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { RESUME_TOKEN_BYTES, RESUME_TOKEN_ENCODING } from "./control-constants.mjs";

export function newResumeToken() {
  return randomBytes(RESUME_TOKEN_BYTES).toString(RESUME_TOKEN_ENCODING);
}

/* 长度不同或不是非空字符串直接 false（timingSafeEqual 要求等长）；等长时按常量时间比较 */
export function tokenEquals(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
