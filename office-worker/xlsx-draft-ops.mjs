/**
 * 把编辑 op 落进草稿覆盖层，同时生成撤销用的反向 op。
 *
 * - 处理器从注册表取（xlsx-op-registry.mjs），和保存共用同一份解析。
 * - 一批 op 先全部校验（表、地址、values 尺寸），任何一个不合法就整批不动，
 *   避免 worker 和前端的操作日志对不上。
 * - 反向 op 一律是 xlsx_set_range_values，值取改之前的「录入文本」（见 inputOfCell），
 *   再输一遍能得到同样的格子；返回时已经倒序，前端把整个数组当一批发回来就是撤销。
 * - 结构类 op（scope=parts）不进草稿，由 xlsx-session-structure / xlsx-save-path 分流，这里拒绝。
 * - 处理器 ctx：resolveSheetId、readCell(sheetId, r0, c0)（叠加草稿后的格子，encodeCell 的形状，没有为 null）、
 *   date1904。一批里先全部规划再写，所以 readCell 看到的是本批之前的状态（前端填充柄一批只发一个 op）。
 * - plan.styleAt(dr, dc)（可选，填充带源格样式）：给样式号就改目标格的 s，null 保留原样式；保存同口径。
 *   反向 op 只还原值，所以会改到样式的批次由会话转走快照撤销（见 draftOpsChangeStyles）。
 *
 * 处理器给的区间是 0 基；草稿内部行号 1 基，在这里换算。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { cellKey } from "./xlsx-deps.mjs";
import "./xlsx-op-kinds.mjs";
import { XLSX_OP } from "./xlsx-op-names.mjs";
import { XLSX_OP_SCOPE, requireXlsxOp, withOpIndex } from "./xlsx-op-registry.mjs";
import { rangeText } from "./xlsx-range-input.mjs";
import { toBaseCell } from "./xlsx-draft-recalc.mjs";

/** 没有 encode 的适配器（测试用的内存假实现）：按 encodeCell 的基本口径给 s / t / v / n / f。 */
function plainEncode(base) {
  const out = { s: base.s ?? 0, t: base.t === "n" || base.t === "b" || base.t === "e" ? base.t : "s", v: String(base.v ?? "") };
  if (out.t === "n" && out.v.trim() !== "" && Number.isFinite(Number(out.v))) out.n = Number(out.v);
  if (base.f) out.f = base.f;
  return out;
}

/** 处理器读格：行列 0 基；草稿有覆盖用覆盖（null = 清空），否则用文件。 */
export function readDraftCell(draft, sheetId, r0, c0) {
  const id = String(sheetId);
  const over = draft.cell(id, r0 + 1, c0);
  const base = over === undefined ? draft.adapter.baseCell(id, r0 + 1, c0) : toBaseCell(over);
  if (!base) return null;
  return draft.adapter.encode ? draft.adapter.encode(id, base) : plainEncode(base);
}

function cellsCtx(draft) {
  return {
    resolveSheetId: (ref) => draft.resolveSheetId(ref),
    readCell: (sheetId, r0, c0) => readDraftCell(draft, sheetId, r0, c0),
    get date1904() {
      return Boolean(draft.adapter.date1904?.());
    },
  };
}

function planOp(draft, op) {
  const handler = requireXlsxOp(op);
  if (handler.scope !== XLSX_OP_SCOPE.CELLS) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, `xlsx session does not support ${op.kind} yet`);
  }
  const plan = handler.cells(op, cellsCtx(draft));
  const { r0, c0, r1, c1 } = plan.range;
  return { ...plan, range: { minRow: r0 + 1, maxRow: r1 + 1, minCol: c0, maxCol: c1 } };
}

function planAll(draft, ops) {
  const list = Array.isArray(ops) ? ops : [];
  return list.map((op, index) => withOpIndex(index, () => planOp(draft, op)));
}

/**
 * 这批会不会把某格的样式改得和现在不一样（会的话要快照撤销）。
 * 规划失败返回 false：留给 applyDraftOps 带下标报错。
 */
export function draftOpsChangeStyles(draft, ops) {
  let plans;
  try {
    plans = planAll(draft, ops);
  } catch {
    return false;
  }
  for (const { sheetId, range, styleAt } of plans) {
    if (typeof styleAt !== "function") continue;
    for (let r = range.minRow; r <= range.maxRow; r += 1) {
      for (let c = range.minCol; c <= range.maxCol; c += 1) {
        const style = styleAt(r - range.minRow, c - range.minCol);
        if (style !== null && style !== undefined && style !== draft.styleAt(sheetId, r, c)) return true;
      }
    }
  }
  return false;
}

/**
 * 应用一批 op。返回 `{ inverse, changed }`：
 * - inverse：撤销这一批要发的 op（已倒序）；
 * - changed：Map<sheetId, 格子键数组>，被直接改到的格子。
 */
export function applyDraftOps(draft, ops) {
  const plans = planAll(draft, ops);
  const inverse = [];
  const changed = new Map();
  for (const { sheetId, range, inputAt, styleAt } of plans) {
    const before = [];
    const keys = changed.get(sheetId) ?? [];
    for (let r = range.minRow; r <= range.maxRow; r += 1) {
      const row = [];
      for (let c = range.minCol; c <= range.maxCol; c += 1) {
        row.push(draft.inputAt(sheetId, r, c));
        const dr = r - range.minRow;
        const dc = c - range.minCol;
        draft.setInput(sheetId, r, c, inputAt(dr, dc), styleAt?.(dr, dc));
        keys.push(cellKey(r, c));
      }
      before.push(row);
    }
    changed.set(sheetId, keys);
    inverse.push({ kind: XLSX_OP.SET_RANGE_VALUES, sheet_id: sheetId, range: rangeText(range), values: before });
  }
  inverse.reverse();
  return { inverse, changed };
}
