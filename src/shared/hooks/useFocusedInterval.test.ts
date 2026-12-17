// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let focusListener: ((focused: boolean) => void) | undefined;

vi.mock("../../platform/windowFocus", () => ({
  subscribeWindowFocus: vi.fn(async (listener: (focused: boolean) => void) => {
    focusListener = listener;
    listener(true);
    return () => {
      focusListener = undefined;
    };
  }),
}));

import { useFocusedInterval } from "./useFocusedInterval";

describe("useFocusedInterval", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    focusListener = undefined;
  });

  it("pauses while blurred and catches up on refocus", async () => {
    const callback = vi.fn();
    renderHook(() => useFocusedInterval(callback, 1000));
    await act(async () => {});

    act(() => vi.advanceTimersByTime(2000));
    expect(callback).toHaveBeenCalledTimes(2);

    act(() => focusListener?.(false));
    act(() => vi.advanceTimersByTime(5000));
    expect(callback).toHaveBeenCalledTimes(2);

    act(() => focusListener?.(true));
    expect(callback).toHaveBeenCalledTimes(3);
    act(() => vi.advanceTimersByTime(1000));
    expect(callback).toHaveBeenCalledTimes(4);
  });

  it("stops and unsubscribes on unmount", async () => {
    const callback = vi.fn();
    const { unmount } = renderHook(() => useFocusedInterval(callback, 1000));
    await act(async () => {});
    unmount();
    act(() => vi.advanceTimersByTime(3000));
    expect(callback).not.toHaveBeenCalled();
    expect(focusListener).toBeUndefined();
  });
});
