/**
 * useDocxCrossSelection 的辅助：单段时设原生选区、端点失效的原因、焦点在不在编辑器里（高亮亮 / 灰）。
 */
import { useEffect, type MutableRefObject, type RefObject } from "react";

import type { DocxModel } from "../model/docxModel";
import { domRangeIn, isRenderedOutsideBody } from "./docxSelectionDom";
import { isValidPoint } from "./docxSelectionModel";
import {
  DOCX_RANGE_EDIT_ERROR,
  type DocxPoint,
  type DocxRangeEditError,
} from "./docxSelectionTypes";

export function setNativeSelection(
  paragraph: HTMLElement,
  anchor: DocxPoint,
  focus: DocxPoint,
): void {
  const start = domRangeIn(paragraph, anchor.offset, anchor.offset);
  const end = domRangeIn(paragraph, focus.offset, focus.offset);
  window
    .getSelection()
    ?.setBaseAndExtent(
      start.startContainer,
      start.startOffset,
      end.startContainer,
      end.startOffset,
    );
}

/** 表格、页眉页脚、单元格里的段落报 OUTSIDE_BODY；找不到或偏移越界报 STALE_POINT。 */
export function pointError(
  model: DocxModel,
  root: HTMLElement | null,
  point: DocxPoint,
): DocxRangeEditError | null {
  if (isValidPoint(model, point)) return null;
  const block = model.blocks.find((item) => item.id === point.paragraphId);
  if (block?.kind === "table") return DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY;
  if (!block && root && isRenderedOutsideBody(root, point.paragraphId)) {
    return DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY;
  }
  return DOCX_RANGE_EDIT_ERROR.STALE_POINT;
}

export function isActiveIn(root: HTMLElement | null): boolean {
  return !!root && document.hasFocus() && root.contains(document.activeElement);
}

/** 焦点离开编辑器：选区保留、高亮变灰；回来再变亮。 */
export function useDocxSelectionFocusSync(
  editorRootRef: RefObject<HTMLElement | null>,
  activeRef: MutableRefObject<boolean>,
  onChange: () => void,
): void {
  useEffect(() => {
    const sync = () => {
      const active = isActiveIn(editorRootRef.current);
      if (active === activeRef.current) return;
      activeRef.current = active;
      onChange();
    };
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    window.addEventListener("blur", sync);
    window.addEventListener("focus", sync);
    return () => {
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
      window.removeEventListener("blur", sync);
      window.removeEventListener("focus", sync);
    };
  }, [activeRef, editorRootRef, onChange]);
}
