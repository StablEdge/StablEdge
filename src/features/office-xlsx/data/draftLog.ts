/**
 * 草稿日志：相对底稿（磁盘上最近一次保存的文件）净生效的 op 序列，纯数据、不可变更新。
 * 用途：保存时压缩成 ChangeSet（changeSetCompact）；会话丢了（OFFICE_XLSX_SESSION_GONE）时重开会话按序重放；
 * 存进 officeDraftStore，切标签不丢。日志里只放能进 ChangeSet 的 OfficeOp。
 *
 * 和撤销栈的对应：
 * - 新动作 / 重做：追加一条（重做记原始 ops，不记 worker 给的快照回滚）；
 * - 撤销：顶上正好是这一步的「做」就弹掉；否则（保存后再撤销到保存前）追加这一步的反向 op；
 *   反向 op 带快照回滚的步过不了保存点（undoStack.markSaved 已丢掉），这里遇到就返回 null；
 * - 重做一步刚被「撤销记录」抵掉的：弹掉那条撤销记录。
 */
import { isXlsxOfficeOp, type XlsxEditOp, type XlsxOfficeOp } from "./editOps";
import type { UndoStep } from "./undoStack";

export type DraftEntry = { stepId: number; undo: boolean; ops: XlsxOfficeOp[] };
export type DraftLog = DraftEntry[];

export const EMPTY_DRAFT_LOG: DraftLog = [];

/** op 是否都能进 ChangeSet（不含会话快照回滚）。 */
export function canLogOps(ops: XlsxEditOp[]): ops is XlsxOfficeOp[] {
  return ops.every(isXlsxOfficeOp);
}

function top(log: DraftLog): DraftEntry | undefined {
  return log.at(-1);
}

export function recordDo(log: DraftLog, step: UndoStep): DraftLog {
  const last = top(log);
  if (last && last.undo && last.stepId === step.id) return log.slice(0, -1);
  return [...log, { stepId: step.id, undo: false, ops: step.ops }];
}

export function recordUndo(log: DraftLog, step: UndoStep): DraftLog | null {
  const last = top(log);
  if (last && !last.undo && last.stepId === step.id) return log.slice(0, -1);
  if (!canLogOps(step.inverse)) return null;
  return [...log, { stepId: step.id, undo: true, ops: step.inverse }];
}

export function draftOps(log: DraftLog): XlsxOfficeOp[] {
  return log.flatMap((entry) => entry.ops);
}

export function isDraftEmpty(log: DraftLog): boolean {
  return log.length === 0;
}
