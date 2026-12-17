import { useLayoutEffect, useRef } from "react";
import { EMPTY_CENTER_SPACER_PROPS, useEmptyCenterBalance } from "./useEmptyCenterBalance";
import { CHAT_COLUMN_CONTAINER_CLASS } from "./wide-column/constants";

/** 悬浮输入区的实测高度，消息列表据此留底部空位、最新一轮据此扣减补高。 */
export const COMPOSER_INSET_VAR = "--chat-composer-inset";

/** 对话视图根节点（rootRef 指向的那个）上的活动标记；子组件靠它 `closest` 找到根节点。 */
export const THREAD_VIEW_ACTIVE_ATTR = "data-thread-view-active";

/**
 * 输入区外层的 class：悬浮时贴底铺满（inset-x-0 定宽），居中时是根节点 flex 列里拉伸的块。
 * 两种都带对话列容器类，提示条、中断卡片、输入框按这一层的 `cqw` 算列宽（见 wide-column）。
 */
export function composerOverlayClassName(floating: boolean): string {
  return floating
    ? `absolute inset-x-0 bottom-0 z-20 bg-surface ${CHAT_COLUMN_CONTAINER_CLASS}`
    : CHAT_COLUMN_CONTAINER_CLASS;
}

/**
 * 输入区悬浮在消息列表之上，不参与列表布局：输入框长高时列表视口高度不变，
 * 上下文不会跟着被顶动。高度写成根节点上的 CSS 变量而不是 React state，
 * 避免输入框每长高一行就让整棵对话树重渲染。
 */
export function useFloatingComposer(floating: boolean) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const overlay = overlayRef.current;
    if (!root || !overlay || !floating) {
      root?.style.removeProperty(COMPOSER_INSET_VAR);
      return;
    }
    const apply = () => root.style.setProperty(COMPOSER_INSET_VAR, `${overlay.offsetHeight}px`);
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(apply);
    observer.observe(overlay);
    return () => {
      observer.disconnect();
      root.style.removeProperty(COMPOSER_INSET_VAR);
    };
  }, [floating]);
  useEmptyCenterBalance(!floating, rootRef, overlayRef);

  return {
    rootRef,
    overlayRef,
    overlayClassName: composerOverlayClassName(floating),
    /** 居中时 composer 下方占位的 props（见 useEmptyCenterBalance）。 */
    centerSpacerProps: EMPTY_CENTER_SPACER_PROPS,
  };
}
