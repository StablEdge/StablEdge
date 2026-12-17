/**
 * 问题导航定位期间对自动贴底的「持有」。
 *
 * 只靠一个布尔锁时，定位自己引起的滚动会把锁解掉：平滑滚动的头几帧、补页前插后的锚定补偿、
 * 渲染窗口换页时浏览器钳制 scrollTop，派发的 scroll 事件都还落在底部容差内，onScroll 据此
 * 解锁，紧随其后的内容变化又把视口贴回底部。持有期间这类不是用户发起的 scroll 不解锁。
 *
 * 持有从点击开始，到定位滚动结束由发起方交还（`begin` 返回的函数）；用户自己滚动、新发送、
 * 开始新的流式输出、点「回到底部」时提前撤销，并通知发起方放弃待定位。业界「跳到消息」
 * （Slack、ChatGPT）同样把点击视为明确意图：定位期间不跟随底部，用户一动就交还。
 */
import { chatTrace } from "./trace";

export interface NavigationHold {
  /** 开始持有并返回交还函数；`onCancel` 只在被撤销（而非交还）时调用。新的持有顶替旧的。 */
  begin: (onCancel: () => void) => () => void;
  active: () => boolean;
  cancel: (reason: string) => void;
}

/** 不持有时的交还函数（只锁定、不持有的调用方拿到它）。 */
export const NO_HOLD = (): void => {};

interface HoldEntry {
  onCancel: () => void;
}

export function createNavigationHold(): NavigationHold {
  let current: HoldEntry | null = null;
  return {
    begin(onCancel) {
      const previous = current;
      const entry: HoldEntry = { onCancel };
      current = entry;
      chatTrace("scroll.navHold");
      if (previous && previous.onCancel !== onCancel) previous.onCancel();
      return () => {
        if (current !== entry) return;
        current = null;
        chatTrace("scroll.navRelease", { reason: "landed" });
      };
    },
    active: () => current !== null,
    cancel(reason) {
      const entry = current;
      if (!entry) return;
      current = null;
      chatTrace("scroll.navRelease", { reason });
      entry.onCancel();
    },
  };
}
