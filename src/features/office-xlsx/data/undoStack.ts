/**
 * Excel 编辑器的撤销 / 重做栈（设计 11.1）：纯数据，不可变更新。
 * - 每个用户动作是一步：forward 是发给 worker 的正向 op，inverse 是 worker edit 返回的反向 op；
 * - 撤销 = 把 inverse 再发给 worker（也是一次 edit），成功后用这次返回的反向 op 作为新的 forward；
 *   重做同理，成功后换新的 inverse（快照编号每次都会变）。所以撤销 / 重做分「取步 → 发 worker → 提交」两段；
 * - 最多 XLSX_UNDO_LIMIT 步，超出丢最旧的；
 * - 保存点：保存时记住当时的栈深，回到这个深度就是「已保存」；保存点所在的那一步被丢掉或被新动作分叉掉，
 *   就再也回不去（一直显示未保存），和 Excel 一致。
 */
import { isSessionOnlyOp, type XlsxEditOp, type XlsxOfficeOp } from "./editOps";

export const XLSX_UNDO_LIMIT = 200;

export type UndoStep = {
  id: number;
  /** 用户动作原始的 op（都能进 ChangeSet），草稿日志重做时记它。 */
  ops: XlsxOfficeOp[];
  /** 重做时发给 worker 的 op；起初就是 ops，撤销后换成 worker 返回的反向 op。 */
  forward: XlsxEditOp[];
  inverse: XlsxEditOp[];
};

export function newStep(id: number, ops: XlsxOfficeOp[], inverse: XlsxEditOp[]): UndoStep {
  return { id, ops, forward: ops, inverse };
}

export type UndoStack = {
  done: UndoStep[];
  undone: UndoStep[];
  /** 已保存状态对应的 done 长度；null = 回不到保存点了。 */
  savedDepth: number | null;
};

export const EMPTY_UNDO_STACK: UndoStack = { done: [], undone: [], savedDepth: 0 };

/** 记一步新动作：清空重做栈；保存点在重做栈里时作废。 */
export function pushStep(stack: UndoStack, step: UndoStep, limit = XLSX_UNDO_LIMIT): UndoStack {
  let savedDepth =
    stack.savedDepth !== null && stack.savedDepth > stack.done.length ? null : stack.savedDepth;
  const done = [...stack.done, step];
  const overflow = Math.max(0, done.length - limit);
  if (overflow > 0) {
    done.splice(0, overflow);
    if (savedDepth !== null) savedDepth = savedDepth - overflow >= 0 ? savedDepth - overflow : null;
  }
  return { done, undone: [], savedDepth };
}

export function peekUndo(stack: UndoStack): UndoStep | null {
  return stack.done.at(-1) ?? null;
}

export function peekRedo(stack: UndoStack): UndoStep | null {
  return stack.undone.at(-1) ?? null;
}

/** 撤销发给 worker 成功后提交：`redo` 是这次 edit 返回的反向 op，之后重做发它。 */
export function commitUndo(stack: UndoStack, stepId: number, redo: XlsxEditOp[]): UndoStack {
  const top = peekUndo(stack);
  if (!top || top.id !== stepId) return stack;
  return {
    done: stack.done.slice(0, -1),
    undone: [...stack.undone, { ...top, forward: redo }],
    savedDepth: stack.savedDepth,
  };
}

/** 重做发给 worker 成功后提交：`inverse` 是这次 edit 返回的反向 op。 */
export function commitRedo(stack: UndoStack, stepId: number, inverse: XlsxEditOp[]): UndoStack {
  const top = peekRedo(stack);
  if (!top || top.id !== stepId) return stack;
  return {
    done: [...stack.done, { ...top, inverse }],
    undone: stack.undone.slice(0, -1),
    savedDepth: stack.savedDepth,
  };
}

/** 快照过期等原因撤销不了：清掉所有更早的撤销步（重做栈也清，回不去了）。 */
export function dropUndoHistory(stack: UndoStack): UndoStack {
  return { done: [], undone: [], savedDepth: stack.savedDepth === stack.done.length ? 0 : null };
}

/**
 * 保存成功：当前深度成为保存点。会话快照只对保存前的底稿有效，反向 op 里带快照回滚的步跨不过保存点，
 * 所以最近一个这样的步和它之前的步都不再能撤销（重做栈里的同理丢掉）。
 */
export function markSaved(stack: UndoStack): UndoStack {
  let barrier = stack.done.length - 1;
  while (barrier >= 0 && !stack.done[barrier]!.inverse.some(isSessionOnlyOp)) barrier -= 1;
  const done = stack.done.slice(barrier + 1);
  const undone = stack.undone.filter((step) => !step.forward.some(isSessionOnlyOp));
  return {
    done,
    undone: undone.length === stack.undone.length ? undone : [],
    savedDepth: done.length,
  };
}

export function isAtSavePoint(stack: UndoStack): boolean {
  return stack.savedDepth === stack.done.length;
}
