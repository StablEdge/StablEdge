/**
 * xlsx op 处理器注册表（附录 A.7，批 2 定）。旧 applyChangeSet、会话草稿、按路径保存三处共用，
 * 各批在 xlsx-op-kinds.mjs 里各加自己的一行 import，不改中心分发。
 *
 * handler = {
 *   kind: string,
 *   scope: "cells" | "parts",
 *   // scope=cells：只改值的 op。按格展开，草稿直接吃，保存时按行写回。
 *   //   range 是 0 基闭区间 { r0, c0, r1, c1 }
 *   cells?(op, ctx) -> { sheetId, range, inputAt(dr, dc) -> CellInput },
 *   // scope=parts：对工作簿部件的纯函数（结构类 op）。撤销靠 XlsxParts 自动记的快照，处理器不写 inverse。
 *   //   可以是 async（返回 Promise），调用方一律 await。
 *   apply?(parts, op, ctx) -> { layoutChanged: string[], sheetsChanged: boolean },
 *   // 可选，只对 scope=parts：这个 op 会让公式的值变（删行列、排序、替换文本等）。
 *   // 按路径保存时一批里只要有一个带它，就在写好的文件上重算全簿公式缓存值（xlsx-save-path）。
 *   recalcAfter?: boolean,
 * }
 *
 * XlsxParts = {
 *   read(name) -> string | null, write(name, xml), remove(name), has(name), names() -> string[],
 *   sheetPart(sheetId) -> name, sheets() -> [{ sheetId, name, part }],
 * }
 * ctx = { resolveSheetId(ref) -> sheetId }   // 认 sheetId 或表名，找不到抛 OFFICE_SHEET_NOT_FOUND
 *
 * CellInput 见 xlsx-range-input.mjs（parseCellInput 的返回）。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

export const XLSX_OP_SCOPE = Object.freeze({ CELLS: "cells", PARTS: "parts" });

const handlers = new Map();

function checkHandler(handler) {
  const kind = handler?.kind;
  if (typeof kind !== "string" || !kind.startsWith("xlsx_")) throw new Error(`invalid xlsx op kind: ${kind}`);
  if (handlers.has(kind)) throw new Error(`xlsx op registered twice: ${kind}`);
  if (handler.recalcAfter !== undefined && typeof handler.recalcAfter !== "boolean") {
    throw new Error(`xlsx op ${kind}: recalcAfter must be a boolean`);
  }
  if (handler.scope === XLSX_OP_SCOPE.CELLS && typeof handler.cells === "function") return;
  if (handler.scope === XLSX_OP_SCOPE.PARTS && typeof handler.apply === "function") return;
  throw new Error(`xlsx op ${kind}: scope ${handler.scope} needs a matching cells/apply function`);
}

/** 登记一个处理器；kind 重复或形状不对直接抛普通 Error（是代码错误，不是用户输入错误）。 */
export function registerXlsxOp(handler) {
  checkHandler(handler);
  handlers.set(handler.kind, Object.freeze({ ...handler }));
}

export function lookupXlsxOp(kind) {
  return handlers.get(kind) ?? null;
}

/** 已登记的全部 kind，排好序（说明文字顺序固定）。调用方要先 import "./xlsx-op-kinds.mjs"，否则是空表。 */
export function listXlsxOpKinds() {
  return [...handlers.keys()].sort();
}

/** 找处理器，没登记抛 OFFICE_OP_UNSUPPORTED。 */
export function requireXlsxOp(op) {
  const handler = lookupXlsxOp(op?.kind);
  if (!handler) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, `unsupported xlsx op: ${op?.kind}`);
  }
  return handler;
}

/** 处理器共用：取必填字段，缺了抛 OFFICE_OP_INVALID。 */
export function requireOpField(op, field) {
  const value = op?.[field];
  if (value === undefined || value === null) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `${op?.kind ?? "op"} requires ${field}`);
  }
  return value;
}

/** 一批 op 里第几个出错：给错误信息加 `ops[i]: ` 前缀后原样抛出。 */
export function withOpIndex(index, fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof OfficeWorkerError) error.message = `ops[${index}]: ${error.message}`;
    throw error;
  }
}
