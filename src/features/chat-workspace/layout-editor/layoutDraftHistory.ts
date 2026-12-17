import { LAYOUT_DRAFT_HISTORY_LIMIT } from "./constants";

/**
 * 布局编辑页草稿的撤销 / 重做栈（纯函数，便于单测）。
 *
 * 拖分隔条这类连续操作只在开始时记一次历史（`checkpoint`），过程中用 `replace` 改
 * 当前值，撤销一次就回到拖动前，而不是一帧一帧往回退。
 */
export interface DraftHistory<T> {
  past: T[];
  present: T;
  future: T[];
}

export function createHistory<T>(present: T): DraftHistory<T> {
  return { past: [], present, future: [] };
}

function pushPast<T>(past: T[], value: T): T[] {
  const next = [...past, value];
  return next.length > LAYOUT_DRAFT_HISTORY_LIMIT ? next.slice(-LAYOUT_DRAFT_HISTORY_LIMIT) : next;
}

/** 产生一次可撤销的改动；新值与当前值相同（同一引用）时不记历史。 */
export function commitChange<T>(history: DraftHistory<T>, next: T): DraftHistory<T> {
  if (next === history.present) return history;
  return { past: pushPast(history.past, history.present), present: next, future: [] };
}

/** 把当前值记进历史但不改它，供连续操作开始前调用。 */
export function checkpoint<T>(history: DraftHistory<T>): DraftHistory<T> {
  return { past: pushPast(history.past, history.present), present: history.present, future: [] };
}

/** 改当前值但不记历史（连续操作过程中）。 */
export function replacePresent<T>(history: DraftHistory<T>, next: T): DraftHistory<T> {
  return next === history.present ? history : { ...history, present: next };
}

export function undo<T>(history: DraftHistory<T>): DraftHistory<T> {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redo<T>(history: DraftHistory<T>): DraftHistory<T> {
  const [next, ...rest] = history.future;
  if (next === undefined) return history;
  return { past: pushPast(history.past, history.present), present: next, future: rest };
}
