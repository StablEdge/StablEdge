import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import { useDecisionDeadline } from "./useDecisionDeadline";

const sidecarFetch = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/sidecar", () => ({ sidecarFetch }));

beforeEach(() => {
  vi.useFakeTimers();
  useCardTimeoutStore.setState({
    untimed: [],
    confirmedUntimed: [],
    releasedAt: {},
    loaded: true,
    saving: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
  sidecarFetch.mockReset();
});

describe("useDecisionDeadline", () => {
  it("每秒倒数，到 0 判为过期并停表", () => {
    const { result } = renderHook(() =>
      useDecisionDeadline({ seconds: 3, category: "shell", active: true }),
    );
    expect(result.current).toEqual({ remaining: 3, expired: false, untimed: false });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.remaining).toBe(2);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current).toEqual({ remaining: 0, expired: true, untimed: false });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current.remaining).toBe(0);
  });

  it("没给时限或已结束时不计时", () => {
    const noLimit = renderHook(() =>
      useDecisionDeadline({ seconds: 0, category: "shell", active: true }),
    );
    expect(noLimit.result.current).toEqual({ remaining: null, expired: false, untimed: false });
    const settled = renderHook(() =>
      useDecisionDeadline({ seconds: 60, category: "shell", active: false }),
    );
    expect(settled.result.current.remaining).toBeNull();
  });

  it("这一类被设为不自动过期时停表", () => {
    useCardTimeoutStore.setState({ untimed: ["shell"] });
    const { result } = renderHook(() =>
      useDecisionDeadline({ seconds: 60, category: "shell", active: true }),
    );
    expect(result.current).toEqual({ remaining: null, expired: false, untimed: true });
  });

  it("给了 startedAt：按创建时刻算截止，已过就挂载即过期", () => {
    const now = Date.now();
    const { result } = renderHook(() =>
      useDecisionDeadline({
        seconds: 360,
        category: "shell",
        active: true,
        startedAt: now - 6 * 3600 * 1000,
      }),
    );
    expect(result.current).toEqual({ remaining: 0, expired: true, untimed: false });
  });

  it("给了 startedAt 但还没到期：从剩余时间接着数，不从满额重数", () => {
    const startedAt = Date.now() - 350 * 1000;
    const { result } = renderHook(() =>
      useDecisionDeadline({ seconds: 360, category: "shell", active: true, startedAt }),
    );
    expect(result.current.remaining).toBe(10);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current).toEqual({ remaining: 0, expired: true, untimed: false });
  });

  it("给了 startedAt：没读到 sidecar 设置或这一类已确认不限时，不判过期", () => {
    const stale = { seconds: 360, category: "shell", active: true, startedAt: 1 };
    useCardTimeoutStore.setState({ loaded: false });
    sidecarFetch.mockReturnValue(new Promise(() => undefined));
    expect(renderHook(() => useDecisionDeadline(stale)).result.current.expired).toBe(false);
    useCardTimeoutStore.setState({ loaded: true, confirmedUntimed: ["shell"] });
    expect(renderHook(() => useDecisionDeadline(stale)).result.current.expired).toBe(false);
  });

  it("倒数途中改成不限时，立即停表", () => {
    const { result } = renderHook(() =>
      useDecisionDeadline({ seconds: 60, category: "shell", active: true }),
    );
    expect(result.current.remaining).toBe(60);
    act(() => {
      useCardTimeoutStore.setState({ untimed: ["shell"] });
    });
    expect(result.current.remaining).toBeNull();
    expect(result.current.untimed).toBe(true);
  });
});
