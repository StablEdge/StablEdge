/**
 * 看板卡片的指针拖动（鼠标、触控板一样）：按下后移动超过 `DRAG_START_DISTANCE` 才算拖，
 * 之前松手仍是点击。拖动中由列自己的 `pointermove` 报告指针在哪一列（不靠 elementFromPoint，
 * 列里的滚动容器、卡片都会冒泡到列上），松手时交给 `onDrop`。Esc 取消。
 *
 * 不用 HTML5 拖放：Tauri 窗口的原生文件拖放会接管 drag 事件，指针事件在 WebView2 里最稳，
 * 仓库里标签栏、文件树也都是指针拖动。
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import type { IssueListIssueRow } from "../list/groupRows";
import { DRAG_START_DISTANCE, type BoardColumnKey } from "./constants";

export interface BoardDragState {
  row: IssueListIssueRow;
  over: BoardColumnKey | null;
  x: number;
  y: number;
  /** 指针相对卡片左上角的偏移，影子卡片跟着指针走时保持抓住的位置。 */
  dx: number;
  dy: number;
  width: number;
}

interface Pending {
  row: IssueListIssueRow;
  x: number;
  y: number;
  dx: number;
  dy: number;
  width: number;
}

const CANCEL_KEY = "Escape";
const PRIMARY_BUTTON = 0;

export function useBoardDrag(onDrop: (row: IssueListIssueRow, to: BoardColumnKey) => void) {
  const [drag, setDrag] = useState<BoardDragState | null>(null);
  const pending = useRef<Pending | null>(null);
  const current = useRef<BoardDragState | null>(null);
  /** 刚拖完：吞掉松手后紧跟着的那次 click，免得顺手打开详情。 */
  const justDragged = useRef(false);
  const dropRef = useRef(onDrop);
  dropRef.current = onDrop;

  const update = useCallback((next: BoardDragState | null) => {
    current.current = next;
    setDrag(next);
  }, []);

  useEffect(() => {
    const onMove = (event: globalThis.PointerEvent) => {
      const start = pending.current;
      if (!start) return;
      const live = current.current;
      if (!live) {
        const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y);
        if (distance < DRAG_START_DISTANCE) return;
        update({ ...start, over: null, x: event.clientX, y: event.clientY });
        return;
      }
      update({ ...live, x: event.clientX, y: event.clientY });
    };
    const onUp = () => {
      const live = current.current;
      pending.current = null;
      if (!live) return;
      justDragged.current = true;
      window.setTimeout(() => {
        justDragged.current = false;
      }, 0);
      update(null);
      if (live.over) dropRef.current(live.row, live.over);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== CANCEL_KEY || !current.current) return;
      event.preventDefault();
      pending.current = null;
      update(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("keydown", onKey);
    };
  }, [update]);

  /** 卡片上按下：记下起点，等移动够远才开始拖；按在卡片里的按钮、链接上不算。 */
  const start = useCallback((row: IssueListIssueRow, event: PointerEvent<HTMLElement>) => {
    if (event.button !== PRIMARY_BUTTON) return;
    if ((event.target as Element).closest("button, a, input, textarea, [role='link']")) return;
    const rect = event.currentTarget.getBoundingClientRect();
    pending.current = {
      row,
      x: event.clientX,
      y: event.clientY,
      dx: event.clientX - rect.left,
      dy: event.clientY - rect.top,
      width: rect.width,
    };
  }, []);

  /** 列上的指针移动：拖动中记下当前在哪一列。 */
  const hover = useCallback(
    (column: BoardColumnKey) => {
      const live = current.current;
      if (live && live.over !== column) update({ ...live, over: column });
    },
    [update],
  );

  /** 指针离开整个看板：不落在任何列上。 */
  const leave = useCallback(() => {
    const live = current.current;
    if (live?.over) update({ ...live, over: null });
  }, [update]);

  const consumeClick = useCallback(() => justDragged.current, []);

  return { drag, start, hover, leave, consumeClick };
}
