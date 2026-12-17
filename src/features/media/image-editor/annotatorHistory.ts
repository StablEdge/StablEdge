import { ANNOTATOR_HISTORY_LIMIT } from "./annotatorConstants";

/**
 * 标注的撤销 / 重做栈（纯函数），写法照 `layoutDraftHistory`。
 *
 * 拖动、画笔这类连续操作的过程态由指针 hook 自己持有，松手时才 `record` 一次，
 * 所以这里不需要 checkpoint / replace，一笔画笔、一次拖动天然就是一步。
 */
export interface AnnotatorHistory<T> {
  past: T[];
  present: T;
  future: T[];
}

export function createAnnotatorHistory<T>(present: T): AnnotatorHistory<T> {
  return { past: [], present, future: [] };
}

function pushPast<T>(past: T[], value: T): T[] {
  const next = [...past, value];
  return next.length > ANNOTATOR_HISTORY_LIMIT ? next.slice(-ANNOTATOR_HISTORY_LIMIT) : next;
}

/** 记一步可撤销的改动；同一引用视为没变，不记历史。新改动清空重做栈。 */
export function recordChange<T>(history: AnnotatorHistory<T>, next: T): AnnotatorHistory<T> {
  if (next === history.present) return history;
  return { past: pushPast(history.past, history.present), present: next, future: [] };
}

export function undoChange<T>(history: AnnotatorHistory<T>): AnnotatorHistory<T> {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redoChange<T>(history: AnnotatorHistory<T>): AnnotatorHistory<T> {
  const [next, ...rest] = history.future;
  if (next === undefined) return history;
  return { past: pushPast(history.past, history.present), present: next, future: rest };
}

export function canUndo<T>(history: AnnotatorHistory<T>): boolean {
  return history.past.length > 0;
}

export function canRedo<T>(history: AnnotatorHistory<T>): boolean {
  return history.future.length > 0;
}

/** 相对原图的改动步数：撤销会减少，撤回原样时为 0。 */
export function changeCount<T>(history: AnnotatorHistory<T>): number {
  return history.past.length;
}
