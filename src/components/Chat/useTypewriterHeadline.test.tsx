import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTypewriterHeadline, type Headline } from "./useTypewriterHeadline";

const DEFAULT: Headline = { prefix: "今天想处理什么", suffix: "问题？" };
const FOCUS: Headline = { prefix: "让我开始来专注的跟踪和处理", suffix: "问题" };

describe("useTypewriterHeadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the initial headline without animating", () => {
    const { result } = renderHook(() => useTypewriterHeadline(DEFAULT, DEFAULT));
    expect(result.current).toEqual({
      text: "今天想处理什么问题？",
      prefixLength: 7,
      typing: false,
    });
  });

  it("deletes the old headline before typing the new one", () => {
    const { result, rerender } = renderHook(
      ({ target }) => useTypewriterHeadline(target, DEFAULT),
      { initialProps: { target: DEFAULT } },
    );
    rerender({ target: FOCUS });

    act(() => void vi.advanceTimersByTime(45 * 3));
    expect(result.current.text).toBe("今天想处理什么");
    expect(result.current.prefixLength).toBe(7);
    expect(result.current.typing).toBe(true);

    act(() => void vi.advanceTimersByTime(45 * 7));
    expect(result.current.text).toBe("");
    act(() => void vi.advanceTimersByTime(45 * 2));
    expect(result.current).toMatchObject({ text: "让我", prefixLength: 13 });

    act(() => void vi.advanceTimersByTime(45 * 20));
    expect(result.current).toEqual({
      text: "让我开始来专注的跟踪和处理问题",
      prefixLength: 13,
      typing: false,
    });
  });

  it("animates when it mounts already in focus mode", () => {
    const { result } = renderHook(() => useTypewriterHeadline(FOCUS, DEFAULT));
    expect(result.current.text).toBe("今天想处理什么问题？");
    act(() => void vi.advanceTimersByTime(45 * 40));
    expect(result.current.text).toBe("让我开始来专注的跟踪和处理问题");
  });
});

describe("useTypewriterHeadline typeOnMount（新建对话页，落地说明 6.4）", () => {
  const TYPE_ON_MOUNT = { typeOnMount: true };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function stubReducedMotion(reduce: boolean) {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: reduce && query === "(prefers-reduced-motion: reduce)",
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
  }

  it("挂载时从空串开始，每 45ms 打一个字，带光标，打完整句后光标消失", () => {
    stubReducedMotion(false);
    const { result } = renderHook(() => useTypewriterHeadline(DEFAULT, DEFAULT, TYPE_ON_MOUNT));
    expect(result.current).toEqual({ text: "", prefixLength: 7, typing: true });

    act(() => void vi.advanceTimersByTime(45));
    expect(result.current).toEqual({ text: "今", prefixLength: 7, typing: true });
    act(() => void vi.advanceTimersByTime(45 * 6));
    expect(result.current.text).toBe("今天想处理什么");
    expect(result.current.typing).toBe(true);

    act(() => void vi.advanceTimersByTime(45 * 3));
    expect(result.current).toEqual({
      text: "今天想处理什么问题？",
      prefixLength: 7,
      typing: false,
    });
    // 打完后不再变。
    act(() => void vi.advanceTimersByTime(45 * 20));
    expect(result.current.text).toBe("今天想处理什么问题？");
  });

  it("减少动画：首帧就是整句，不打字、没有光标", () => {
    stubReducedMotion(true);
    const { result } = renderHook(() => useTypewriterHeadline(DEFAULT, DEFAULT, TYPE_ON_MOUNT));
    expect(result.current).toEqual({
      text: "今天想处理什么问题？",
      prefixLength: 7,
      typing: false,
    });
    act(() => void vi.advanceTimersByTime(45 * 20));
    expect(result.current.text).toBe("今天想处理什么问题？");
  });

  it("挂载时已是专注模式：从空串直接打专注标题", () => {
    stubReducedMotion(false);
    const { result } = renderHook(() => useTypewriterHeadline(FOCUS, DEFAULT, TYPE_ON_MOUNT));
    expect(result.current).toEqual({ text: "", prefixLength: 13, typing: true });
    act(() => void vi.advanceTimersByTime(45 * 15));
    expect(result.current).toEqual({
      text: "让我开始来专注的跟踪和处理问题",
      prefixLength: 13,
      typing: false,
    });
  });

  it("打完后换标题：仍然先删到公共前缀再打新标题", () => {
    stubReducedMotion(false);
    const { result, rerender } = renderHook(
      ({ target }) => useTypewriterHeadline(target, DEFAULT, TYPE_ON_MOUNT),
      { initialProps: { target: DEFAULT } },
    );
    act(() => void vi.advanceTimersByTime(45 * 10));
    expect(result.current.text).toBe("今天想处理什么问题？");

    rerender({ target: FOCUS });
    act(() => void vi.advanceTimersByTime(45 * 3));
    expect(result.current).toMatchObject({ text: "今天想处理什么", prefixLength: 7, typing: true });
    act(() => void vi.advanceTimersByTime(45 * 9));
    expect(result.current).toMatchObject({ text: "让我", prefixLength: 13 });
    act(() => void vi.advanceTimersByTime(45 * 20));
    expect(result.current).toEqual({
      text: "让我开始来专注的跟踪和处理问题",
      prefixLength: 13,
      typing: false,
    });
  });
});
