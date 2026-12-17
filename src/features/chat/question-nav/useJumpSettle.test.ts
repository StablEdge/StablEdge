// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NAV_JUMP_SETTLE_TIMEOUT_MS, useJumpSettle } from "./useJumpSettle";

/** 记录 Promise 是否已兑现（不阻塞用例）。 */
function track(promise: Promise<void>) {
  const state = { settled: false };
  void promise.then(() => {
    state.settled = true;
  });
  return state;
}

/** 跑完两帧 rAF（定位回调一帧、检查一帧）和随后的微任务。 */
async function flushFrames() {
  await act(async () => {
    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();
    await Promise.resolve();
  });
}

describe("useJumpSettle", () => {
  beforeEach(() => {
    // cancelAnimationFrame 必须一起假：只假 rAF 时，真的 cancel 撤不掉假帧，顶替用例会误报。
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const pendingTurnIdRef: { current: string | null } = { current: null };
    const hook = renderHook(({ turns }) => useJumpSettle(pendingTurnIdRef, turns), {
      initialProps: { turns: [] as string[] },
    });
    return { pendingTurnIdRef, hook };
  }

  it("请求隔两帧（加载层画出来后）才发，目标挂载、定位完成后兑现", async () => {
    const { pendingTurnIdRef, hook } = setup();
    const request = vi.fn(() => {
      pendingTurnIdRef.current = "t1";
    });
    let state = { settled: false };
    act(() => {
      state = track(hook.result.current.begin(request));
    });
    expect(request).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(request).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(request).toHaveBeenCalledTimes(1);

    // 补页了但目标还没挂上：不兑现。
    hook.rerender({ turns: ["t0"] });
    await flushFrames();
    expect(state.settled).toBe(false);

    // useQuestionNav 定位完成后清空 pendingTurnIdRef。
    pendingTurnIdRef.current = null;
    hook.rerender({ turns: ["t0", "t1"] });
    await flushFrames();
    expect(state.settled).toBe(true);
  });

  it("目标一直挂不上时超时兑现，并清掉待定位（日后挂上也不再拉过去）", async () => {
    const { pendingTurnIdRef, hook } = setup();
    let state = { settled: false };
    act(() => {
      state = track(
        hook.result.current.begin(() => {
          pendingTurnIdRef.current = "t9";
        }),
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(NAV_JUMP_SETTLE_TIMEOUT_MS);
      await Promise.resolve();
    });
    expect(state.settled).toBe(true);
    expect(pendingTurnIdRef.current).toBeNull();
  });

  it("新的跳转顶替旧的时，旧的立即兑现、未发出的旧请求撤销", async () => {
    const { hook } = setup();
    const firstRequest = vi.fn();
    const secondRequest = vi.fn();
    let first = { settled: false };
    let second = { settled: false };
    act(() => {
      first = track(hook.result.current.begin(firstRequest));
    });
    act(() => {
      second = track(hook.result.current.begin(secondRequest));
    });
    await flushFrames();
    expect(first.settled).toBe(true);
    expect(second.settled).toBe(false);
    expect(firstRequest).not.toHaveBeenCalled();
    expect(secondRequest).toHaveBeenCalledTimes(1);
  });

  it("卸载时兑现", async () => {
    const { hook } = setup();
    let state = { settled: false };
    act(() => {
      state = track(hook.result.current.begin(() => {}));
    });
    hook.unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(state.settled).toBe(true);
  });
});
