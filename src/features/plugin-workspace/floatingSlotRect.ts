/**
 * 「浮层照着占位槽摆位」的共用测量（插件工作区面板、插件编辑器保活层共用）。
 *
 * iframe 只要在 DOM 里换了父节点就会重新加载，所以插件 UI 住在一层固定定位的浮层里，
 * 布局树里只放占位槽；浮层按槽位的 `getBoundingClientRect` 把自己摆到同一个位置。
 * 本模块只负责跟踪槽位矩形，不关心槽位从哪个登记表来。
 */
import { useLayoutEffect, useState } from "react";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import { PANE_SLIDING_ATTR, usePaneCloseSlideStore } from "../../stores/paneCloseSlideStore";

export interface SlotRect {
  left: number;
  top: number;
  width: number;
  height: number;
  /** 所在槽位正在滑出时，浮层按那块的边界裁切（clip-path inset）；平时为 null。 */
  clip: string | null;
}

/** 跟踪某个槽位当前的位置与大小；槽位不在场时返回 `null`。 */
export function useFloatingSlotRect(slot: HTMLElement | null): SlotRect | null {
  const [rect, setRect] = useState<SlotRect | null>(null);
  const sliding = usePaneCloseSlideStore((state) => state.sliding > 0);

  useLayoutEffect(() => {
    if (!slot) {
      setRect(null);
      return;
    }
    let frame = 0;
    let followFrame = 0;
    const measure = () => {
      const box = slot.getBoundingClientRect();
      const clip = slidingClip(slot, box);
      setRect((current) =>
        current &&
        current.left === box.left &&
        current.top === box.top &&
        current.width === box.width &&
        current.height === box.height &&
        current.clip === clip
          ? current
          : { left: box.left, top: box.top, width: box.width, height: box.height, clip },
      );
    };
    const schedule = () => {
      if (typeof requestAnimationFrame !== "function") {
        measure();
        return;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };

    measure();
    // 滑出期间槽位尺寸不变、只在移动，RO 与布局通知都不会响，只能逐帧跟。
    if (sliding && typeof requestAnimationFrame === "function") {
      const follow = () => {
        measure();
        followFrame = requestAnimationFrame(follow);
      };
      followFrame = requestAnimationFrame(follow);
    }
    // 尺寸变化（拖分隔条、藏栏、窗口缩放）由 RO 兜住；纯位移（同尺寸换位）靠布局 store 的
    // 变更通知补齐——两者都走同一次 rAF 合并测量。
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    observer?.observe(slot);
    const offLayout = useWorkspaceLayoutStore.subscribe(schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(frame);
        cancelAnimationFrame(followFrame);
      }
      observer?.disconnect();
      offLayout();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [slot, sliding]);

  return rect;
}

/** 槽位落在正在滑出的那一块里时，把浮层裁到那块的可见范围内。 */
function slidingClip(slot: HTMLElement, box: DOMRect): string | null {
  const host = slot.closest(`[${PANE_SLIDING_ATTR}]`);
  if (!host) return null;
  const clip = host.getBoundingClientRect();
  const top = Math.max(0, clip.top - box.top);
  const right = Math.max(0, box.right - clip.right);
  const bottom = Math.max(0, box.bottom - clip.bottom);
  const left = Math.max(0, clip.left - box.left);
  return `inset(${top}px ${right}px ${bottom}px ${left}px)`;
}
