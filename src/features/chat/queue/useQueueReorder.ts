/**
 * 排队消息按住把手拖动排序（指针事件实现，原因同 `useChipPointerDrag`：WebView2 下
 * HTML5 DnD 的 drop 不触发）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { queuedMessagesFor, useQueuedMessageStore } from "../../../stores/queuedMessageStore";

/** 当前对话是否有排队消息：决定输入框上沿是否收成直角、与队列接成一体。 */
export function useHasQueuedMessages(threadId: string | null): boolean {
  return useQueuedMessageStore((state) => queuedMessagesFor(state, threadId).length > 0);
}

/** 行元素标记，值为队列项 id；落点按各行中线判定。 */
export const QUEUE_ROW_ATTR = "data-queue-row";

export interface QueueDragState {
  id: string;
  /** 插入槽位：0..n，表示插到第 `slot` 行之前（n = 末尾）。 */
  slot: number;
}

function slotAt(list: HTMLElement, y: number): number {
  const rows = Array.from(list.querySelectorAll<HTMLElement>(`[${QUEUE_ROW_ATTR}]`));
  const index = rows.findIndex((row) => {
    const box = row.getBoundingClientRect();
    return y < box.top + box.height / 2;
  });
  return index < 0 ? rows.length : index;
}

/** 槽位 → 移除自身后的目标下标；不动返回 null。 */
export function targetIndex(ids: string[], id: string, slot: number): number | null {
  const from = ids.indexOf(id);
  if (from < 0) return null;
  const to = slot > from ? slot - 1 : slot;
  return to === from ? null : to;
}

/** 第 `index` 行要画插入线的位置；落点等于原位（拖了没动）时不画。 */
export function dropLineFor(
  ids: string[],
  drag: QueueDragState | null,
  index: number,
): "top" | "bottom" | null {
  if (!drag) return null;
  const from = ids.indexOf(drag.id);
  if (drag.slot === from || drag.slot === from + 1) return null;
  if (drag.slot === index) return "top";
  if (index === ids.length - 1 && drag.slot === ids.length) return "bottom";
  return null;
}

export function useQueueReorder(ids: string[], onMove: (id: string, toIndex: number) => void) {
  const listRef = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<QueueDragState | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const idsRef = useRef(ids);
  const onMoveRef = useRef(onMove);
  useEffect(() => {
    idsRef.current = ids;
    onMoveRef.current = onMove;
  });

  useEffect(() => () => cleanupRef.current?.(), []);

  const startDrag = useCallback(
    (id: string) => (event: React.PointerEvent) => {
      const list = listRef.current;
      if (event.button !== 0 || !list) return;
      event.preventDefault();
      setDrag({ id, slot: slotAt(list, event.clientY) });
      const onMove = (e: PointerEvent) => setDrag({ id, slot: slotAt(list, e.clientY) });
      const finish = (commit: boolean, y: number) => {
        cleanupRef.current?.();
        setDrag(null);
        if (!commit) return;
        const to = targetIndex(idsRef.current, id, slotAt(list, y));
        if (to !== null) onMoveRef.current(id, to);
      };
      const onUp = (e: PointerEvent) => finish(true, e.clientY);
      const onCancel = (e: PointerEvent) => finish(false, e.clientY);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      cleanupRef.current = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        cleanupRef.current = null;
      };
    },
    [],
  );

  return { listRef, drag, startDrag };
}
