/**
 * query 分发（设计附录 A.1b）：按 kind 查登记表，不写中心 switch。
 * 登记清单在 xlsx-session-query-kinds.mjs：每个 kind 一行 import，各批只加自己的那行。
 * handler(session, query) 返回的结果不用带 kind，这里补上（Rust 侧按 kind 反序列化）。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

const handlers = new Map();

/** 同一个 kind 登记两次直接抛错（两批撞名要当场发现）。 */
export function registerQueryKind(kind, handler) {
  if (typeof handler !== "function") throw new TypeError(`xlsx query ${kind}: handler must be a function`);
  if (handlers.has(kind)) throw new Error(`xlsx query kind ${kind} registered twice`);
  handlers.set(kind, handler);
}

/** 没登记的 kind 抛 OFFICE_XLSX_NOT_IMPLEMENTED。 */
export async function runQuery(session, query) {
  const handler = handlers.get(query?.kind);
  if (!handler) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.XLSX_NOT_IMPLEMENTED, `xlsx query kind ${query?.kind} not registered`);
  }
  const result = await handler(session, query);
  return { ...result, kind: query.kind };
}

/** 已登记的 kind（自检和日志用）。 */
export function registeredQueryKinds() {
  return [...handlers.keys()];
}
