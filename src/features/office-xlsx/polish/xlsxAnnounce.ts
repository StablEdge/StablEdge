/**
 * 读屏播报的纯逻辑（批 4，0.4.5.x）：拼播报文案、防抖合并。界面挂载见 XlsxLiveRegion.tsx。
 *
 * - 一个防抖窗口里同一类只留最后一条；出窗口时按「切表 → 编辑态 → 对象 → 格子」的顺序拼成一句播出。
 * - 文案全走 i18n（office.xlsxPolish.a11y.*），这里只接 t。
 */
import type { TFunction } from "i18next";

import type { XlsxRange, XlsxSheetObject } from "../../../generated/commands";
import { BLOCK_PENDING, type XlsxCellRead } from "../data/blockCacheTypes";
import { cellRef } from "../model/xlsxModel";

export type XlsxAnnounceKind = "sheet" | "edit" | "object" | "cell";

const ANNOUNCE_ORDER: readonly XlsxAnnounceKind[] = ["sheet", "edit", "object", "cell"];
/** 拼接各段之间的分隔（读屏会在这里停顿）。 */
const PART_SEPARATOR = " ";
const KEY = "office.xlsxPolish.a11y";

export class XlsxAnnouncer {
  private readonly parts = new Map<XlsxAnnounceKind, string>();
  private handle: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly emit: (text: string) => void,
    private readonly delayMs: number,
  ) {}

  push(kind: XlsxAnnounceKind, text: string): void {
    this.parts.set(kind, text);
    if (this.handle !== null) clearTimeout(this.handle);
    this.handle = setTimeout(() => this.flush(), this.delayMs);
  }

  flush(): void {
    this.handle = null;
    const text = ANNOUNCE_ORDER.map((kind) => this.parts.get(kind))
      .filter((part): part is string => Boolean(part))
      .join(PART_SEPARATOR);
    this.parts.clear();
    if (text) this.emit(text);
  }

  dispose(): void {
    if (this.handle !== null) clearTimeout(this.handle);
    this.handle = null;
    this.parts.clear();
  }
}

/** 选区块的 A1 写法；单格返回 null（地址已在格子播报里）。 */
export function rangeLabel(range: XlsxRange | undefined): string | null {
  if (!range || (range.r0 === range.r1 && range.c0 === range.c1)) return null;
  return `${cellRef(range.r0, range.c0)}:${cellRef(range.r1, range.c1)}`;
}

/**
 * 活动格播报：地址、值，有公式带公式；选了多格时再带选区。块还没到（BLOCK_PENDING）返回 null，调用方等下一帧。
 */
export function describeCell(
  t: TFunction,
  pos: { row: number; col: number },
  read: XlsxCellRead,
  range: XlsxRange | undefined,
): string | null {
  if (read === BLOCK_PENDING) return null;
  const ref = cellRef(pos.row, pos.col);
  const value = read?.v ?? "";
  let text: string;
  if (read?.f) text = t(`${KEY}.cellFormula`, { ref, value, formula: `=${read.f}` });
  else if (value) text = t(`${KEY}.cell`, { ref, value });
  else text = t(`${KEY}.cellEmpty`, { ref });
  const label = rangeLabel(range);
  return label ? `${text}${PART_SEPARATOR}${t(`${KEY}.range`, { range: label })}` : text;
}

/** 选中对象的播报：类型 + 替代文本（没有就用对象名）。 */
export function describeObject(t: TFunction, object: XlsxSheetObject): string {
  const kind = t(`${KEY}.kind.${object.kind}`);
  const name = object.altText?.trim() || object.name.trim();
  return name ? t(`${KEY}.object`, { kind, name }) : t(`${KEY}.objectUnnamed`, { kind });
}

export function describeSheet(t: TFunction, name: string): string {
  return t(`${KEY}.sheet`, { name });
}

export function describeEdit(t: TFunction, editing: { row: number; col: number } | null): string {
  return editing
    ? t(`${KEY}.editStart`, { ref: cellRef(editing.row, editing.col) })
    : t(`${KEY}.editEnd`);
}
