/** 注释层的显示辅助：评论框标题、按选择器在 iframe 里找圆点位置。 */
import type { TFunction } from "i18next";
import { SELECTION_LABEL_TEXT_CHARS } from "./constants";
import { boxOf, type BoxRect } from "./geometry";
import { clipText } from "./htmlAnnotationReference";
import { elementLabel } from "./snapshot";
import type { LayerSelection } from "./useAnnotationSelection";
import { frameDocument } from "./useFrameTracking";

const WHITESPACE_RUN = /\s+/g;

/** 评论框标题：选中文字 / 框选区域尺寸 / 元素（多选写「等 N 个」）。 */
export function selectionLabelOf(target: LayerSelection, box: BoxRect, t: TFunction): string {
  if (target.kind === "area") {
    if (target.text) {
      const text = target.text.replace(WHITESPACE_RUN, " ").trim();
      return t("htmlAnnotate.selectionLabel", {
        text: clipText(text, SELECTION_LABEL_TEXT_CHARS),
      });
    }
    return t("htmlAnnotate.areaLabel", {
      width: Math.round(box.width),
      height: Math.round(box.height),
    });
  }
  const [first] = target.elements;
  const label = elementLabel(first);
  if (target.elements.length === 1) return label;
  return t("htmlAnnotate.multiLabel", { label, count: target.elements.length });
}

/** 按选择器在 iframe 当前文档里找元素的框；找不到或选择器非法返回 null。 */
export function locateInFrame(iframe: HTMLIFrameElement | null, selector: string): BoxRect | null {
  try {
    const el = frameDocument(iframe)?.querySelector(selector);
    return el ? boxOf(el) : null;
  } catch {
    return null;
  }
}
