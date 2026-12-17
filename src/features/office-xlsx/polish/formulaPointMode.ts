import { XLSX_FORMULA_PREFIX, XLSX_POINT_MODE_TRIGGERS, XLSX_STRING_QUOTE } from "./constants";
import { formatRangeRef } from "./formulaRefTokens";
import type { XlsxRangeLike } from "./rangeTypes";

/**
 * 点选模式（Excel 的 Point 模式）：编辑公式时光标在运算符、括号、逗号后面，点格子 / 方向键 / 拖选 = 把引用插进公式，活动格不动。
 * 刚插进去的引用记为 pending；接着再点别的格子或按方向键时替换它，用户打了别的字符就清掉。
 * 本文件只做文本计算，键盘和指针事件由编辑浮层（批 2 的 XlsxCellEditor）转过来；组字期间调用方不要进点选。
 */

export type XlsxTextSpan = { start: number; end: number };

export type XlsxPointModeState = {
  /** 上一次点选插入的引用在公式里的位置；null = 下一次点选是新插入 */
  pending: XlsxTextSpan | null;
};

export const XLSX_POINT_MODE_IDLE: XlsxPointModeState = { pending: null };

export type XlsxPointModeEdit = { text: string; caret: number; state: XlsxPointModeState };

/** caret 是否落在字符串常量里（"..." 内，"" 为转义）。 */
export function isInsideString(text: string, caret: number): boolean {
  let inside = false;
  for (let i = 0; i < caret && i < text.length; i += 1) {
    if (text[i] === XLSX_STRING_QUOTE) inside = !inside;
  }
  return inside;
}

/** 光标位置能不能开始点选：是公式、不在字符串里、前一个非空白字符是触发符。 */
export function canStartPointMode(text: string, caret: number): boolean {
  if (!text.startsWith(XLSX_FORMULA_PREFIX) || caret < XLSX_FORMULA_PREFIX.length) return false;
  if (isInsideString(text, caret)) return false;
  let i = caret - 1;
  while (i >= 0 && /\s/.test(text[i] ?? "")) i -= 1;
  return i >= 0 && XLSX_POINT_MODE_TRIGGERS.has(text[i] ?? "");
}

/** pending 还有效吗：光标正好停在它末尾，而且文本没被改短到它之外。 */
export function isPendingLive(text: string, caret: number, state: XlsxPointModeState): boolean {
  const pending = state.pending;
  return (
    pending !== null &&
    pending.end === caret &&
    pending.end <= text.length &&
    pending.start < pending.end
  );
}

/** 当前是否处于点选：要么有有效的 pending（继续替换），要么光标位置允许开始点选。 */
export function isPointModeActive(text: string, caret: number, state: XlsxPointModeState): boolean {
  return isPendingLive(text, caret, state) || canStartPointMode(text, caret);
}

/**
 * 点选一个区间：有有效 pending 时替换它，否则在光标处插入。
 * sheetName 传引用目标所在的表名；和正在编辑的格同一张表时传 null（不写表名前缀）。
 * 不在点选状态时返回 null，调用方按普通的选格处理。
 */
export function applyPointRef(
  text: string,
  caret: number,
  state: XlsxPointModeState,
  range: XlsxRangeLike,
  sheetName: string | null,
): XlsxPointModeEdit | null {
  const ref = formatRangeRef(range, sheetName);
  if (isPendingLive(text, caret, state) && state.pending) {
    const { start, end } = state.pending;
    const next = `${text.slice(0, start)}${ref}${text.slice(end)}`;
    const newEnd = start + ref.length;
    return { text: next, caret: newEnd, state: { pending: { start, end: newEnd } } };
  }
  if (!canStartPointMode(text, caret)) return null;
  const next = `${text.slice(0, caret)}${ref}${text.slice(caret)}`;
  const newEnd = caret + ref.length;
  return { text: next, caret: newEnd, state: { pending: { start: caret, end: newEnd } } };
}

/** 用户自己输入了字符、移动了光标或删了字：结束这次点选。 */
export function endPointMode(): XlsxPointModeState {
  return XLSX_POINT_MODE_IDLE;
}
