// @vitest-environment jsdom
/**
 * useQuestionNav 跳转定位：已挂载轮次的落点（问题气泡 / 吸顶气泡原始位置 / 模型切换分割线），
 * 以及未挂载问题经虚拟窗口补页后落定。共用夹具见 useQuestionNav.testUtils.ts。
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useQuestionNav } from "./useQuestionNav";
import {
  flushRaf,
  installQuestionNavTestHooks,
  makeRound,
  makeScrollBox,
  makeTurn,
} from "./useQuestionNav.testUtils";

installQuestionNavTestHooks();

describe("useQuestionNav 跳转定位", () => {
  it("scrollToQuestion 把对应轮次的问题滚到视口顶部", () => {
    const content = document.createElement("div");
    const { round } = makeRound("u1");
    content.appendChild(round);
    const { scrollBox, scrollTo } = makeScrollBox(content, { top: 50, scrollTop: 100 });
    vi.spyOn(round, "getBoundingClientRect").mockReturnValue({ top: 250 } as DOMRect);

    const { result } = renderHook(() =>
      useQuestionNav({
        turns: [makeTurn("u1", "user", "q1")],
        scrollContainerRef: { current: scrollBox },
        contentRef: { current: content },
      }),
    );

    act(() => {
      result.current.scrollToQuestion(0);
    });
    // 11-21 起导航跳转一律即时定位（NAV_JUMP_SCROLL_BEHAVIOR），近距离也不再平滑。
    expect(scrollTo).toHaveBeenCalledWith({ top: 300, behavior: "auto" });
  });

  // 已滚过的轮次里，吸顶气泡被推到轮次底部；按它的实时位置定位会落到该轮底部。
  it("吸顶气泡被推到轮次底部时，仍按它在文档流中的原始位置定位", () => {
    const content = document.createElement("div");
    const { round, bubble, divider } = makeRound("u1", { divider: true });
    content.appendChild(round);
    const { scrollBox, scrollTo } = makeScrollBox(content, { top: 0, scrollTop: 2000 });
    vi.spyOn(round, "getBoundingClientRect").mockReturnValue({ top: -900 } as DOMRect);
    vi.spyOn(divider!, "getBoundingClientRect").mockReturnValue({ bottom: -870 } as DOMRect);
    const bubbleRect = vi
      .spyOn(bubble, "getBoundingClientRect")
      .mockReturnValue({ top: -60 } as DOMRect);
    bubble.parentElement!.style.marginTop = "24px";

    const { result } = renderHook(() =>
      useQuestionNav({
        turns: [makeTurn("u1", "user", "q1")],
        scrollContainerRef: { current: scrollBox },
        contentRef: { current: content },
      }),
    );

    act(() => {
      result.current.scrollToQuestion(0);
    });
    expect(scrollTo).toHaveBeenCalledWith({ top: 2000 - 870 + 24, behavior: "auto" });
    expect(bubbleRect).not.toHaveBeenCalled();
  });

  it("模型切换标记滚到轮次顶部（分割线所在位置），而不是用户气泡", () => {
    const content = document.createElement("div");
    const { round, divider } = makeRound("u1", { divider: true });
    content.appendChild(round);
    const { scrollBox, scrollTo } = makeScrollBox(content);
    vi.spyOn(round, "getBoundingClientRect").mockReturnValue({ top: 120 } as DOMRect);
    vi.spyOn(divider!, "getBoundingClientRect").mockReturnValue({ bottom: 150 } as DOMRect);

    const { result } = renderHook(() =>
      useQuestionNav({
        turns: [makeTurn("u1", "user", "q1")],
        scrollContainerRef: { current: scrollBox },
        contentRef: { current: content },
      }),
    );

    act(() => {
      result.current.scrollToQuestion(0, "modelSwitch");
    });
    expect(scrollTo).toHaveBeenCalledWith({ top: 120, behavior: "auto" });
  });

  it("提纲保留未挂载问题，并请求虚拟窗口定位后完成跳转", () => {
    const content = document.createElement("div");
    const { scrollBox, scrollTo } = makeScrollBox(content);
    const onRequestQuestionFocus = vi.fn();
    const allTurns = [makeTurn("u1", "user", "q1"), makeTurn("u2", "user", "q2")];
    const { result, rerender } = renderHook(
      ({ renderedTurns }) =>
        useQuestionNav({
          turns: allTurns,
          renderedTurns,
          scrollContainerRef: { current: scrollBox },
          contentRef: { current: content },
          onRequestQuestionFocus,
        }),
      { initialProps: { renderedTurns: [allTurns[1]] } },
    );

    act(() => void result.current.scrollToQuestion(0));
    flushRaf(); // 补页请求隔两帧、等加载层画出来才发（useJumpSettle）。
    flushRaf();
    expect(result.current.questions).toHaveLength(2);
    expect(onRequestQuestionFocus).toHaveBeenCalledWith({ turnId: "u1", content: "q1" });

    const { round } = makeRound("u1");
    vi.spyOn(round, "getBoundingClientRect").mockReturnValue({ top: 400 } as DOMRect);
    content.appendChild(round);
    rerender({ renderedTurns: [allTurns[0]] });
    flushRaf(); // 挂上后连续两帧位置不变才落定（useJumpLanding）。
    flushRaf();

    expect(scrollTo).toHaveBeenCalledWith({ top: 400, behavior: "auto" });
    expect(onRequestQuestionFocus).toHaveBeenCalledWith(null);
  });
});
