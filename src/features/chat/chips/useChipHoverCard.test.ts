// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHIP_HOVER_CLOSE_DELAY_MS,
  CHIP_HOVER_OPEN_DELAY_MS,
  useChipHoverCard,
} from "./useChipHoverCard";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("useChipHoverCard", () => {
  it("指针停 300ms 才弹卡，提前离开不弹", () => {
    const chip = document.createElement("span");
    const { result } = renderHook(() => useChipHoverCard());
    expect(CHIP_HOVER_OPEN_DELAY_MS).toBe(300);
    act(() => result.current.hoverEnter(chip));
    advance(CHIP_HOVER_OPEN_DELAY_MS - 1);
    expect(result.current.anchor).toBeNull();
    advance(1);
    expect(result.current.anchor).toBe(chip);

    const other = document.createElement("span");
    act(() => result.current.close());
    act(() => result.current.hoverEnter(other));
    advance(CHIP_HOVER_OPEN_DELAY_MS / 2);
    act(() => result.current.hoverLeave());
    advance(CHIP_HOVER_OPEN_DELAY_MS);
    expect(result.current.anchor).toBeNull();
  });

  it("离开包裹后留空档，指针移进卡片就不收", () => {
    const chip = document.createElement("span");
    const { result } = renderHook(() => useChipHoverCard());
    act(() => result.current.hoverEnter(chip));
    advance(CHIP_HOVER_OPEN_DELAY_MS);
    act(() => result.current.hoverLeave());
    advance(CHIP_HOVER_CLOSE_DELAY_MS / 2);
    act(() => result.current.holdOpen());
    advance(CHIP_HOVER_CLOSE_DELAY_MS);
    expect(result.current.anchor).toBe(chip);
    act(() => result.current.hoverLeave());
    advance(CHIP_HOVER_CLOSE_DELAY_MS);
    expect(result.current.anchor).toBeNull();
  });

  it("单击立即弹出并钉住，指针离开也不收，close 才收", () => {
    const chip = document.createElement("span");
    const { result } = renderHook(() => useChipHoverCard());
    act(() => result.current.pin(chip));
    expect(result.current.anchor).toBe(chip);
    act(() => result.current.hoverLeave());
    advance(CHIP_HOVER_CLOSE_DELAY_MS * 2);
    expect(result.current.anchor).toBe(chip);
    act(() => result.current.close());
    expect(result.current.anchor).toBeNull();
  });

  it("换到另一个包裹时先收起旧卡，再按延迟弹新卡", () => {
    const first = document.createElement("span");
    const second = document.createElement("span");
    const { result } = renderHook(() => useChipHoverCard());
    act(() => result.current.pin(first));
    act(() => result.current.hoverEnter(second));
    expect(result.current.anchor).toBeNull();
    advance(CHIP_HOVER_OPEN_DELAY_MS);
    expect(result.current.anchor).toBe(second);
  });
});
