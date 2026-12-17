/** ListEditor 的纯逻辑：拆条、去重、按上限截断。不碰 DOM，方便单测。 */

const LINE_BREAK_RE = /\r\n|\r|\n/;

/** 标签外观默认的分隔符：中英文逗号。 */
export const CHIP_SEPARATOR_RE = /[,，]/;

/** 按换行（以及额外分隔符）拆成多条：去首尾空白、去空行。 */
export function splitEntries(text: string, separator?: RegExp): string[] {
  const lines = text.split(LINE_BREAK_RE);
  const parts = separator ? lines.flatMap((line) => line.split(separator)) : lines;
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** 一段文本里是否不止一条（粘贴多行时要拆开）。 */
export function hasMultipleEntries(text: string, separator?: RegExp): boolean {
  return LINE_BREAK_RE.test(text) || (separator !== undefined && separator.test(text));
}

export interface MergeResult {
  next: string[];
  /** 已在列表里（或这批里重复）而没加进去的。 */
  duplicates: string[];
  /** 超过上限没加进去的条数。 */
  overflow: number;
}

/** 把新条目接到列表后面：跳过重复，超过 `max` 的丢掉并计数。 */
export function mergeEntries(
  current: readonly string[],
  incoming: readonly string[],
  max?: number,
) {
  const next = [...current];
  const duplicates: string[] = [];
  let overflow = 0;
  for (const item of incoming) {
    if (next.includes(item)) {
      duplicates.push(item);
    } else if (max !== undefined && next.length >= max) {
      overflow += 1;
    } else {
      next.push(item);
    }
  }
  return { next, duplicates, overflow } satisfies MergeResult;
}

/** 换行分隔字符串 ⇄ 条目数组（旧接口是一行一条的文本区）。读入时去空行、去重。 */
export function entriesFromText(text: string): string[] {
  return [...new Set(splitEntries(text))];
}

export function entriesToText(items: readonly string[]): string {
  return items.join("\n");
}
