// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useQuestionNav } from "./useQuestionNav";
// 跳转定位的用例在 useQuestionNav.jump.test.tsx，两边共用这份夹具。
import {
  ResizeObserverMock,
  flushRaf,
  installQuestionNavTestHooks,
  makeRound,
  makeScrollBox,
  makeTurn,
  rafCallbacks,
  setNumberProperty,
} from "./useQuestionNav.testUtils";

installQuestionNavTestHooks();

describe("useQuestionNav", () => {
  it("只收集用户问题，助手回答不进提纲", () => {
    const { result } = renderHook(() =>
      useQuestionNav({
        turns: [
          makeTurn("u1", "user", "早退呢"),
          makeTurn("a1", "assistant", "助手长回答"),
          makeTurn("u2", "user", "试用期，给 0.5n 补偿"),
        ],
        scrollContainerRef: { current: null },
        contentRef: { current: null },
      }),
    );

    expect(result.current.questions).toEqual([
      { turnId: "u1", content: "早退呢" },
      { turnId: "u2", content: "试用期，给 0.5n 补偿" },
    ]);
    expect(result.current.visible).toBe(true);
  });

  it("内容溢出时才显示，并按视口顶部的轮次更新 activeIdx（只测量轮次容器）", () => {
    const scrollBox = document.createElement("div");
    const content = document.createElement("div");
    const { round: first, bubble: firstBubble } = makeRound("u1");
    const { round: second } = makeRound("u2");
    const { round: third } = makeRound("u3");
    content.append(first, second, third);
    scrollBox.appendChild(content);
    document.body.appendChild(scrollBox);

    setNumberProperty(scrollBox, "scrollHeight", 1000);
    setNumberProperty(scrollBox, "clientHeight", 200);
    setNumberProperty(scrollBox, "scrollTop", 0);
    vi.spyOn(scrollBox, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue({ top: -40 } as DOMRect);
    vi.spyOn(second, "getBoundingClientRect").mockReturnValue({ top: 10 } as DOMRect);
    const thirdRect = vi
      .spyOn(third, "getBoundingClientRect")
      .mockReturnValue({ top: 600 } as DOMRect);
    const bubbleRect = vi.spyOn(firstBubble, "getBoundingClientRect");

    const { result } = renderHook(() =>
      useQuestionNav({
        turns: [
          makeTurn("u1", "user", "q1"),
          makeTurn("u2", "user", "q2"),
          makeTurn("u3", "user", "q3"),
        ],
        scrollContainerRef: { current: scrollBox },
        contentRef: { current: content },
      }),
    );
    flushRaf();

    expect(result.current.visible).toBe(true);
    expect(result.current.activeIdx).toBe(1);
    // 越过阈值的第一轮之后不再测量；轮次内部节点从不测量。
    expect(thirdRect).toHaveBeenCalledTimes(1);
    expect(bubbleRect).not.toHaveBeenCalled();
  });

  it("对话区隐藏（切 tab 保活的 display:none）时不按全 0 的 rect 改 activeIdx，恢复可见后再算", () => {
    const content = document.createElement("div");
    const rounds = ["u1", "u2", "u3"].map((id) => makeRound(id).round);
    content.append(...rounds);
    const { scrollBox } = makeScrollBox(content);
    document.body.appendChild(scrollBox);
    const tops = [-40, 10, 600];
    let visible = true;
    rounds.forEach((round, i) =>
      vi
        .spyOn(round, "getBoundingClientRect")
        .mockImplementation(() => ({ top: visible ? tops[i] : 0 }) as DOMRect),
    );
    scrollBox.checkVisibility = () => visible;
    const { result } = renderHook(() =>
      useQuestionNav({
        turns: ["u1", "u2", "u3"].map((id) => makeTurn(id, "user")),
        scrollContainerRef: { current: scrollBox },
        contentRef: { current: content },
      }),
    );
    flushRaf();
    expect(result.current.activeIdx).toBe(1);

    // 隐藏时 RO 触发：rect 全 0，按旧逻辑会把当前项写成最后一个已挂载轮次（2）。
    visible = false;
    act(() => ResizeObserverMock.instances[0].callback([], {} as ResizeObserver));
    flushRaf();
    expect(result.current.activeIdx).toBe(1);

    // 恢复可见：对话区恢复滚动位置后（这里第三轮滚上来了）再按实测 rect 算。
    visible = true;
    tops[2] = 5;
    act(() => ResizeObserverMock.instances[0].callback([], {} as ResizeObserver));
    flushRaf();
    expect(result.current.activeIdx).toBe(2);
  });

  it("turns 更新不重建监听，卸载时清掉 RAF", () => {
    const scrollBox = document.createElement("div");
    const content = document.createElement("div");
    scrollBox.appendChild(content);
    setNumberProperty(scrollBox, "scrollHeight", 800);
    setNumberProperty(scrollBox, "clientHeight", 200);
    setNumberProperty(scrollBox, "scrollTop", 0);

    const scrollRef = { current: scrollBox };
    const contentRef = { current: content };

    const { rerender, unmount } = renderHook(
      ({ turns }) =>
        useQuestionNav({
          turns,
          scrollContainerRef: scrollRef,
          contentRef,
        }),
      { initialProps: { turns: [makeTurn("u1", "user")] } },
    );
    flushRaf();

    expect(ResizeObserverMock.instances).toHaveLength(1);
    expect(ResizeObserverMock.instances[0].observed).toEqual([content, scrollBox]);

    rerender({ turns: [makeTurn("u1", "user"), makeTurn("u2", "user")] });
    expect(ResizeObserverMock.instances).toHaveLength(1);

    act(() => {
      scrollBox.dispatchEvent(new Event("scroll"));
    });
    expect(rafCallbacks.size).toBe(1);
    const pendingRaf = [...rafCallbacks.keys()][0];
    unmount();

    expect(cancelAnimationFrame).toHaveBeenCalledWith(pendingRaf);
    expect(ResizeObserverMock.instances[0].disconnect).toHaveBeenCalledOnce();
    expect(rafCallbacks.size).toBe(0);
  });
});
