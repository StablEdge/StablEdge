/**
 * 「保持某元素在视口里的位置」：持有期间由调用方每帧 keep()，把元素顶的位移补回滚动容器。
 * 用于气泡进出编辑的变形过渡（外框钉住，模式条往上长）。
 *
 * 和 useChatScroll 协调：持有期间它暂停跟随贴底、不把补偿引起的 scroll 当成用户上滚，
 * 同一时刻只有这里在改 scrollTop；浏览器自带的滚动锚定也先关掉，免得双倍补偿。
 */
import { chatTrace } from "./trace";

/** 每次补偿的最小位移，小于它不写 scrollTop。 */
const KEEP_EPSILON_PX = 0.01;
const OVERFLOW_ANCHOR_NONE = "none";

const holdCounts = new WeakMap<HTMLElement, number>();
/** 第一个持有者进来之前容器原本的 overflow-anchor；嵌套持有时后来者量到的已是 none，不能各自记。 */
const savedAnchors = new WeakMap<HTMLElement, string>();

/** 滚动容器上是否有元素正在被钉住。 */
export function isPositionHeld(container: HTMLElement | null): boolean {
  return !!container && (holdCounts.get(container) ?? 0) > 0;
}

export interface PositionHold {
  /** 把元素顶补回持有开始时的位置。 */
  keep: () => void;
  release: () => void;
}

/** `top`：要保持的视口坐标，缺省取元素当前位置（元素已经变过时传变之前量的值）。 */
export function holdElementPosition(
  container: HTMLElement,
  element: HTMLElement,
  top = element.getBoundingClientRect().top,
): PositionHold {
  const count = holdCounts.get(container) ?? 0;
  if (count === 0) {
    savedAnchors.set(container, container.style.overflowAnchor);
    container.style.overflowAnchor = OVERFLOW_ANCHOR_NONE;
  }
  holdCounts.set(container, count + 1);
  chatTrace("scroll.holdElement", { top: Math.round(top) });
  let released = false;
  return {
    keep: () => {
      if (released) return;
      const dy = element.getBoundingClientRect().top - top;
      if (Math.abs(dy) > KEEP_EPSILON_PX) container.scrollTop += dy;
    },
    release: () => {
      if (released) return;
      released = true;
      const left = (holdCounts.get(container) ?? 1) - 1;
      if (left > 0) {
        holdCounts.set(container, left);
        return;
      }
      holdCounts.delete(container);
      container.style.overflowAnchor = savedAnchors.get(container) ?? "";
      savedAnchors.delete(container);
    },
  };
}
