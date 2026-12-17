// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSidebarFloatingStore } from "../../stores/sidebarFloatingStore";
import { SIDEBAR_DOCK } from "./sidebarDocking";
import { useSidebarPresentation } from "./useSidebarPresentation";

const DOCK_MIN_WIDTH = 1276;

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
}

function floatingOpen(): boolean {
  const { pinned, railVisible, hovering } = useSidebarFloatingStore.getState();
  return pinned || (railVisible && hovering);
}

beforeEach(() => {
  vi.useFakeTimers();
  // rAF 在假时钟下不会自己跑，直接同步执行，让 resize 的节流回调落地。
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  useSidebarFloatingStore.setState({ pinned: false, railVisible: false, hovering: false });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useSidebarPresentation", () => {
  it("宽度不够时侧栏降级为图标栏，抽屉仅在悬停期间打开", () => {
    setViewportWidth(1150);
    const { result } = renderHook(() =>
      useSidebarPresentation({ sidebarOpen: true, expandedDockMinWidth: DOCK_MIN_WIDTH }),
    );

    expect(result.current.dock).toBe(SIDEBAR_DOCK.RAIL);
    expect(floatingOpen()).toBe(false);

    act(() => result.current.onFloatingPointerEnter());
    expect(floatingOpen()).toBe(true);
    act(() => {
      result.current.onFloatingPointerLeave();
      vi.advanceTimersByTime(1_000);
    });
    expect(floatingOpen()).toBe(false);
  });

  it("收起态下悬停划出抽屉，移开后延时收起", () => {
    setViewportWidth(1600);
    const { result } = renderHook(() =>
      useSidebarPresentation({ sidebarOpen: false, expandedDockMinWidth: DOCK_MIN_WIDTH }),
    );

    expect(floatingOpen()).toBe(false);

    act(() => result.current.onFloatingPointerEnter());
    expect(floatingOpen()).toBe(true);

    // 指针从图标栏移向抽屉的途中两边都不 hover，宽限期内不能收。
    act(() => {
      result.current.onFloatingPointerLeave();
      vi.advanceTimersByTime(50);
    });
    expect(floatingOpen()).toBe(true);

    act(() => result.current.onFloatingPointerEnter());
    act(() => vi.advanceTimersByTime(1_000));
    expect(floatingOpen()).toBe(true);

    act(() => {
      result.current.onFloatingPointerLeave();
      vi.advanceTimersByTime(1_000);
    });
    expect(floatingOpen()).toBe(false);
  });

  it("已停靠展开时悬停不再叠一层抽屉", () => {
    setViewportWidth(1600);
    const { result } = renderHook(() =>
      useSidebarPresentation({ sidebarOpen: true, expandedDockMinWidth: DOCK_MIN_WIDTH }),
    );

    expect(result.current.dock).toBe(SIDEBAR_DOCK.EXPANDED);
    act(() => result.current.onFloatingPointerEnter());
    expect(floatingOpen()).toBe(false);
  });

  it("恰好等于停靠下限时仍然停靠", () => {
    // 与系统最小尺寸的衔接点：这里若判成悬浮，窗口在该宽度会永远停在降级态。
    setViewportWidth(DOCK_MIN_WIDTH);
    const { result } = renderHook(() =>
      useSidebarPresentation({ sidebarOpen: true, expandedDockMinWidth: DOCK_MIN_WIDTH }),
    );
    expect(result.current.dock).toBe(SIDEBAR_DOCK.EXPANDED);
  });

  it("非对话页没有宽度约束，再窄也停靠", () => {
    setViewportWidth(320);
    const { result } = renderHook(() =>
      useSidebarPresentation({ sidebarOpen: true, expandedDockMinWidth: 0 }),
    );
    expect(result.current.dock).toBe(SIDEBAR_DOCK.EXPANDED);
  });

  it("缩放窗口时只在跨越阈值的那一刻重渲", () => {
    // 侧栏子树里挂着整份会话列表，拖窗口边框时若每帧重渲，缩放会肉眼可见地卡。
    setViewportWidth(1600);
    let renders = 0;
    renderHook(() => {
      renders += 1;
      return useSidebarPresentation({ sidebarOpen: true, expandedDockMinWidth: DOCK_MIN_WIDTH });
    });
    const baseline = renders;

    for (const width of [1580, 1500, 1400, 1300]) {
      act(() => {
        setViewportWidth(width);
        window.dispatchEvent(new Event("resize"));
      });
    }
    expect(renders).toBe(baseline);

    act(() => {
      setViewportWidth(1150);
      window.dispatchEvent(new Event("resize"));
    });
    expect(renders).toBeGreaterThan(baseline);
  });

  it("窗口恢复宽度后按已记录的展开偏好重新停靠", () => {
    setViewportWidth(1150);
    const { result } = renderHook(() =>
      useSidebarPresentation({ sidebarOpen: true, expandedDockMinWidth: DOCK_MIN_WIDTH }),
    );
    expect(floatingOpen()).toBe(false);

    act(() => {
      setViewportWidth(1600);
      window.dispatchEvent(new Event("resize"));
    });

    expect(result.current.dock).toBe(SIDEBAR_DOCK.EXPANDED);
    expect(floatingOpen()).toBe(false);
  });
});
