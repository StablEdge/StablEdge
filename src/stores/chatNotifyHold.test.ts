/**
 * 对话 store 的暂缓通知（Q-286 1c）：暂缓区间内状态立刻改、订阅者不立刻收到；积压的通知到点、
 * 遇普通 set 或显式冲刷时一次发出，旧状态是暂缓开始前的那份。默认关闭，本文件自己开关。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import {
  flushChatNotify,
  holdChatNotify,
  isChatNotifyHoldEnabled,
  setChatNotifyHoldEnabled,
  STREAM_BACKGROUND_NOTIFY_MS,
  withNotifyHold,
} from "./chatNotifyHold";

interface Counter {
  n: number;
  bump: () => void;
}

function makeStore() {
  return create<Counter>()(
    withNotifyHold((set) => ({ n: 0, bump: () => set((s) => ({ n: s.n + 1 })) })),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  setChatNotifyHoldEnabled(false);
  vi.useRealTimers();
});

describe("暂缓通知默认关闭", () => {
  it("未打开时 hold 里的 set 照常同步通知", () => {
    expect(isChatNotifyHoldEnabled()).toBe(false);
    const store = makeStore();
    const listener = vi.fn();
    store.subscribe(listener);
    holdChatNotify(() => store.getState().bump());
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("打开后", () => {
  beforeEach(() => setChatNotifyHoldEnabled(true));

  it("暂缓区间内状态立刻改、不通知；到点只通知一次，旧状态是暂缓开始前的", () => {
    const store = makeStore();
    const listener = vi.fn();
    store.subscribe(listener);
    holdChatNotify(() => {
      store.getState().bump();
      store.getState().bump();
      expect(store.getState().n).toBe(2);
    });
    holdChatNotify(() => store.getState().bump());
    expect(store.getState().n).toBe(3);
    expect(listener).not.toHaveBeenCalled();

    vi.advanceTimersByTime(STREAM_BACKGROUND_NOTIFY_MS - 1);
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(listener).toHaveBeenCalledTimes(1);
    const [state, previous] = listener.mock.calls[0];
    expect(state.n).toBe(3);
    expect(previous.n).toBe(0);
  });

  it("普通 set 顺带发出积压，旧状态仍是暂缓开始前的；之后不再到点重发", () => {
    const store = makeStore();
    const listener = vi.fn();
    store.subscribe(listener);
    holdChatNotify(() => store.getState().bump());
    store.getState().bump();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0].n).toBe(2);
    expect(listener.mock.calls[0][1].n).toBe(0);
    vi.advanceTimersByTime(STREAM_BACKGROUND_NOTIFY_MS * 2);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("flushChatNotify 立刻发出；没有积压时什么也不做", () => {
    const store = makeStore();
    const listener = vi.fn();
    store.subscribe(listener);
    flushChatNotify();
    expect(listener).not.toHaveBeenCalled();
    holdChatNotify(() => store.getState().bump());
    flushChatNotify();
    expect(listener).toHaveBeenCalledTimes(1);
    flushChatNotify();
    vi.advanceTimersByTime(STREAM_BACKGROUND_NOTIFY_MS);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("嵌套只认最外层：内层结束后仍在暂缓", () => {
    const store = makeStore();
    const listener = vi.fn();
    store.subscribe(listener);
    holdChatNotify(() => {
      holdChatNotify(() => store.getState().bump());
      store.getState().bump();
    });
    expect(listener).not.toHaveBeenCalled();
    store.getState().bump();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][1].n).toBe(0);
  });

  it("run 抛错也退出暂缓（try/finally）", () => {
    const store = makeStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(() =>
      holdChatNotify(() => {
        store.getState().bump();
        throw new Error("boom");
      }),
    ).toThrow("boom");
    store.getState().bump();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0].n).toBe(2);
  });

  it("关闭时先把积压的发出去", () => {
    const store = makeStore();
    const listener = vi.fn();
    store.subscribe(listener);
    holdChatNotify(() => store.getState().bump());
    setChatNotifyHoldEnabled(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("退订后不再收到积压的通知", () => {
    const store = makeStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    holdChatNotify(() => store.getState().bump());
    off();
    flushChatNotify();
    expect(listener).not.toHaveBeenCalled();
  });
});
