import { useLayoutEffect, type CSSProperties, type RefObject } from "react";
import { EXAMPLE_PROMPTS_TEST_ID } from "./example-prompts/constants";

/** 空白新对话居中时，示例卡区的实测高度（px），写在对话视图根节点上。 */
export const EMPTY_CENTER_OFFSET_VAR = "--chat-empty-center-offset";

/**
 * 居中布局底部占位的 props。根节点是「消息列表（问候语贴底）+ 输入区（输入框 + 示例卡）+ 占位」的
 * flex 列，列表和占位平分剩余高度时，居中的是「输入框 + 示例卡」，输入框偏上。
 * 占位用负的上外边距把示例卡高度让出来，居中的就只剩输入框（用户 11-23 13:0x 定）：问候语贴在
 * 输入框上方、示例卡挂在下方，都不参与居中。
 * 最小高度保证示例卡不越过底边：放不下时占位缩到 0，退回原来的流式排布，由外层滚动。
 * 没有示例卡（专注模式、只读子代理、旁问、关了示例）时不写变量，两个值都是 0，和原来一样。
 * 负外边距让占位叠在输入区上面（DOM 在后、层级更高），必须不接点击，否则会挡住输入框工具条和示例卡。
 */
export const EMPTY_CENTER_SPACER_PROPS: { className: string; style: CSSProperties } = {
  className: "pointer-events-none flex-1",
  style: {
    marginTop: `calc(-1 * var(${EMPTY_CENTER_OFFSET_VAR}, 0px))`,
    minHeight: `var(${EMPTY_CENTER_OFFSET_VAR}, 0px)`,
  },
};

const EXAMPLES_SELECTOR = `[data-testid="${EXAMPLE_PROMPTS_TEST_ID}"]`;

/** 量示例卡区高度，写进 EMPTY_CENTER_OFFSET_VAR。 */
export function useEmptyCenterBalance(
  enabled: boolean,
  rootRef: RefObject<HTMLDivElement | null>,
  overlayRef: RefObject<HTMLDivElement | null>,
): void {
  useLayoutEffect(() => {
    const root = rootRef.current;
    const overlay = overlayRef.current;
    if (!enabled || !root || !overlay) {
      root?.style.removeProperty(EMPTY_CENTER_OFFSET_VAR);
      return;
    }
    const apply = () => {
      const examples = overlay.querySelector<HTMLElement>(EXAMPLES_SELECTOR)?.offsetHeight ?? 0;
      if (examples === 0) {
        root.style.removeProperty(EMPTY_CENTER_OFFSET_VAR);
        return;
      }
      root.style.setProperty(EMPTY_CENTER_OFFSET_VAR, `${examples}px`);
    };
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(apply);
    observer.observe(overlay);
    return () => {
      observer.disconnect();
      root.style.removeProperty(EMPTY_CENTER_OFFSET_VAR);
    };
  }, [enabled, rootRef, overlayRef]);
}
