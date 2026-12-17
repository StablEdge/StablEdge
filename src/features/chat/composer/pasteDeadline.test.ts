import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPasteDeadline } from "./pasteDeadline";

describe("startPasteDeadline", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("期限内 settle：返回 true，之后到点也不再触发超时", () => {
    const onExpire = vi.fn();
    const deadline = startPasteDeadline(1_000, onExpire);
    vi.advanceTimersByTime(999);
    expect(deadline.settle()).toBe(true);
    expect(deadline.settle()).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it("到点只触发一次超时，迟到的 settle 一律返回 false", () => {
    const onExpire = vi.fn();
    const deadline = startPasteDeadline(1_000, onExpire);
    vi.advanceTimersByTime(1_000);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(deadline.settle()).toBe(false);
    expect(deadline.settle()).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});
