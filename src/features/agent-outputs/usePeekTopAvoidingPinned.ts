import { useEffect, useState, type RefObject } from "react";
import {
  ARTIFACT_ENTRY_OFFSET_PX,
  ARTIFACT_ENTRY_SIZE_PX,
  ARTIFACT_PEEK_AVOID_ATTR,
  ARTIFACT_PEEK_GAP_PX,
  ARTIFACT_PEEK_WIDTH_PX,
} from "./drawerConstants";

/**
 * 小窗的上边距：默认贴入口顶；对话列表里吸顶的用户气泡（带 `ARTIFACT_PEEK_AVOID_ATTR`）
 * 与小窗横向重叠、且挡住小窗原位置时，下移到气泡下沿之下，不再盖住气泡。
 */
function measurePeekTop(host: HTMLElement, peekHeight: number): number {
  const hostRect = host.getBoundingClientRect();
  const peekRight =
    hostRect.right - (ARTIFACT_ENTRY_OFFSET_PX + ARTIFACT_ENTRY_SIZE_PX + ARTIFACT_PEEK_GAP_PX);
  const peekLeft = peekRight - ARTIFACT_PEEK_WIDTH_PX;
  const defaultBottom = ARTIFACT_ENTRY_OFFSET_PX + peekHeight;
  let top = ARTIFACT_ENTRY_OFFSET_PX;
  for (const el of host.querySelectorAll<HTMLElement>(`[${ARTIFACT_PEEK_AVOID_ATTR}]`)) {
    const rect = el.getBoundingClientRect();
    const relTop = rect.top - hostRect.top;
    const relBottom = rect.bottom - hostRect.top;
    const overlapsX = rect.right > peekLeft && rect.left < peekRight;
    const overlapsY = relBottom > 0 && relTop < defaultBottom;
    if (overlapsX && overlapsY) top = Math.max(top, Math.round(relBottom) + ARTIFACT_PEEK_GAP_PX);
  }
  return top;
}

export function usePeekTopAvoidingPinned(
  rootRef: RefObject<HTMLElement | null>,
  active: boolean,
  peekHeight: number,
): number {
  const [top, setTop] = useState(ARTIFACT_ENTRY_OFFSET_PX);

  useEffect(() => {
    const host = rootRef.current?.parentElement;
    // 不显示时保留上一次的位置，淡出动画里小窗不跳。
    if (!active || !host) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setTop(measurePeekTop(host, peekHeight));
      });
    };
    schedule();
    // scroll 不冒泡，在宿主上捕获阶段监听才能收到列表滚动；新一轮吸顶由 DOM 变动触发。
    host.addEventListener("scroll", schedule, true);
    const resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(host);
    const mutationObserver = new MutationObserver(schedule);
    mutationObserver.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [ARTIFACT_PEEK_AVOID_ATTR],
    });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      host.removeEventListener("scroll", schedule, true);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [rootRef, active, peekHeight]);

  return top;
}
