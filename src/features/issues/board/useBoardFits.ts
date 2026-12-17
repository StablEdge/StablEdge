/**
 * 看板放不放得下：量页面宽度，和「所有栏目都取最小宽」的总宽比较。放不下时待办页改用列表显示
 *（只影响这次显示，不改按账号记住的显示方式），宽度回来了再变回看板。
 */
import { useLayoutEffect, useState, type RefObject } from "react";
import { BOARD_COLUMN_MIN_PX, BOARD_GAP_PX, BOARD_PADDING_X_PX } from "./constants";

/** columnCount 个栏目都取最小宽时，看板需要的总宽（px）。 */
export function boardMinWidth(columnCount: number): number {
  if (columnCount <= 0) return 0;
  return columnCount * BOARD_COLUMN_MIN_PX + (columnCount - 1) * BOARD_GAP_PX + BOARD_PADDING_X_PX;
}

/** 宽度还没量到（0，如测试环境）时按放得下处理，避免先闪一下列表。 */
export function boardFits(width: number, columnCount: number): boolean {
  return width <= 0 || width >= boardMinWidth(columnCount);
}

export function useBoardFits(ref: RefObject<HTMLElement | null>, columnCount: number): boolean {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    setWidth(node.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return boardFits(width, columnCount);
}
