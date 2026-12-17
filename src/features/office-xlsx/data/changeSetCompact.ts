/**
 * 保存前把草稿日志压成 ChangeSet（设计 11.2）：
 * - 改值的 op（写一格 / 写公式 / 写一片）如果被后面同表的改值 op 整个盖住，就丢掉，
 *   所以同一格改多次只留最后一次；部分重叠的都留着，按原顺序交给 worker，结果不变；
 * - 其余 xlsx op（增删表、插删行列、改样式……）是屏障：前后的改值互不合并，屏障本身原样保序；
 * - 地址解析不了的 op 原样保留，让 worker 报错，前端不吞。
 * 只按 sheet_id 字符串比较；同一张表一处写 sheetId 一处写表名时不合并，只是少压一点。
 */
import { XLSX_DOC_KIND } from "../constants";
import type { OfficeChangeSet } from "../../../generated/commands";
import {
  isValueOp,
  rangeContains,
  valueOpRange,
  type XlsxOfficeOp,
  type XlsxRange,
} from "./editOps";

type Pending = { op: XlsxOfficeOp; sheetId: string; range: XlsxRange };

function compactSegment(segment: Pending[]): XlsxOfficeOp[] {
  const kept: Pending[] = [];
  for (let index = segment.length - 1; index >= 0; index -= 1) {
    const item = segment[index]!;
    const covered = kept.some(
      (later) => later.sheetId === item.sheetId && rangeContains(later.range, item.range),
    );
    if (!covered) kept.push(item);
  }
  return kept.reverse().map((item) => item.op);
}

export function compactOps(ops: XlsxOfficeOp[]): XlsxOfficeOp[] {
  const out: XlsxOfficeOp[] = [];
  let segment: Pending[] = [];
  const flush = () => {
    out.push(...compactSegment(segment));
    segment = [];
  };
  for (const op of ops) {
    const range = isValueOp(op) ? valueOpRange(op) : null;
    if (isValueOp(op) && range) {
      segment.push({ op, sheetId: op.sheet_id, range });
      continue;
    }
    flush();
    out.push(op);
  }
  flush();
  return out;
}

export function buildChangeSet(ops: XlsxOfficeOp[]): OfficeChangeSet {
  return { doc_kind: XLSX_DOC_KIND, ops: compactOps(ops) };
}
