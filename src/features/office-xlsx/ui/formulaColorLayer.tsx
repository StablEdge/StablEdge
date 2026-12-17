/**
 * 编辑框 / 编辑栏里公式引用的彩色字（批 4 renderFormulaUnderlay，gridBridge.ts ④）。
 *
 * 做法：输入框照常收键、显示光标和选区，只把自己的字设成透明（光标色保留）；彩色字放在同一位置、
 * 同样的边框宽度 / 内边距 / 字号 / 换行，叠在输入框上面且不接鼠标，看上去就是输入框里的字变了色。
 * 只在编辑中、内容以 = 开头、没在输入法组字时启用：组字时浏览器要在输入框里画下划线，这时照常显示。
 * 单行编辑栏会横向滚动：彩色层不换行，滚动位置跟着输入框（syncFormulaColorScroll）。
 */
import type { CSSProperties, ReactNode, RefObject } from "react";

import { XLSX_FORMULA_PREFIX } from "../polish/constants";

/** 输入框启用彩色字时加的类：字透明、光标保持前景色。 */
export const FORMULA_COLOR_INPUT_CLASS = "text-transparent caret-fg";

export function formulaColorEnabled(
  underlay: ((info: { text: string }) => ReactNode) | undefined,
  editingHere: boolean,
  text: string,
  composing: boolean,
): boolean {
  return (
    underlay !== undefined && editingHere && !composing && text.startsWith(XLSX_FORMULA_PREFIX)
  );
}

type FormulaColorLayerProps = {
  render: (info: { text: string }) => ReactNode;
  text: string;
  /** 和输入框一致的边框宽度 / 内边距 / 字号 / 换行类（边框颜色由这里设成透明）。 */
  className: string;
  style?: CSSProperties;
  /** 单行：不换行，横向滚动跟着输入框。 */
  singleLine?: boolean;
  layerRef?: RefObject<HTMLDivElement | null>;
};

export function FormulaColorLayer({
  render,
  text,
  className,
  style,
  singleLine = false,
  layerRef,
}: FormulaColorLayerProps) {
  return (
    <div
      ref={layerRef}
      aria-hidden="true"
      data-xlsx-formula-color=""
      className={`pointer-events-none overflow-hidden border-transparent text-fg ${className}`}
      style={style}
    >
      {singleLine ? (
        <div className="w-max whitespace-pre">{render({ text })}</div>
      ) : (
        render({ text })
      )}
    </div>
  );
}

/** 编辑栏横向滚动后，把彩色层滚到同样位置。 */
export function syncFormulaColorScroll(
  input: HTMLInputElement | HTMLTextAreaElement | null,
  layer: HTMLDivElement | null,
): void {
  if (!input || !layer) return;
  layer.scrollLeft = input.scrollLeft;
  layer.scrollTop = input.scrollTop;
}
