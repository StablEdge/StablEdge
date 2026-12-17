// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EXAMPLE_PROMPTS_TEST_ID } from "./example-prompts/constants";
import { CHAT_SCROLL_ROOT_ATTR } from "./system-turn/constants";
import {
  EMPTY_CENTER_OFFSET_VAR,
  EMPTY_CENTER_SPACER_PROPS,
  useEmptyCenterBalance,
} from "./useEmptyCenterBalance";

const GREETING_PX = 120;
const EXAMPLES_PX = 150;

function withHeight<T extends HTMLElement>(el: T, px: number): T {
  Object.defineProperty(el, "offsetHeight", { configurable: true, value: px });
  return el;
}

/** 对话视图根节点：消息列表（滚动容器即问候语）+ 输入区（可选示例卡）。 */
function buildView(withExamples: boolean) {
  const root = document.createElement("div");
  const list = document.createElement("div");
  const scroll = withHeight(document.createElement("div"), GREETING_PX);
  scroll.setAttribute(CHAT_SCROLL_ROOT_ATTR, "");
  list.appendChild(scroll);
  const overlay = document.createElement("div");
  if (withExamples) {
    const examples = withHeight(document.createElement("div"), EXAMPLES_PX);
    examples.setAttribute("data-testid", EXAMPLE_PROMPTS_TEST_ID);
    overlay.appendChild(examples);
  }
  root.append(list, overlay);
  return { rootRef: { current: root }, overlayRef: { current: overlay } };
}

describe("useEmptyCenterBalance", () => {
  it("居中且有示例卡时，只把示例卡高度写到根节点（问候语不参与，居中的是输入框）", () => {
    const { rootRef, overlayRef } = buildView(true);
    renderHook(() => useEmptyCenterBalance(true, rootRef, overlayRef));
    expect(rootRef.current.style.getPropertyValue(EMPTY_CENTER_OFFSET_VAR)).toBe(
      `${EXAMPLES_PX}px`,
    );
  });

  it("没有示例卡（专注模式、只读子代理等）时不写变量，布局和原来一样", () => {
    const { rootRef, overlayRef } = buildView(false);
    renderHook(() => useEmptyCenterBalance(true, rootRef, overlayRef));
    expect(rootRef.current.style.getPropertyValue(EMPTY_CENTER_OFFSET_VAR)).toBe("");
  });

  it("离开居中布局（发出第一条后）清掉变量", () => {
    const { rootRef, overlayRef } = buildView(true);
    const { rerender } = renderHook(
      ({ enabled }) => useEmptyCenterBalance(enabled, rootRef, overlayRef),
      { initialProps: { enabled: true } },
    );
    rerender({ enabled: false });
    expect(rootRef.current.style.getPropertyValue(EMPTY_CENTER_OFFSET_VAR)).toBe("");
  });

  it("占位用同一个变量做负上边距和最小高度，变量缺省时两者都是 0", () => {
    const { style } = EMPTY_CENTER_SPACER_PROPS;
    expect(style.marginTop).toBe(`calc(-1 * var(${EMPTY_CENTER_OFFSET_VAR}, 0px))`);
    expect(style.minHeight).toBe(`var(${EMPTY_CENTER_OFFSET_VAR}, 0px)`);
  });

  it("占位叠在输入区上面，不接点击，不挡能力按钮和示例卡", () => {
    expect(EMPTY_CENTER_SPACER_PROPS.className.split(" ")).toContain("pointer-events-none");
  });
});
