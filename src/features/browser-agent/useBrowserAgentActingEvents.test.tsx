import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT } from "../../platform/events";
import { useBrowserAgentActingStore } from "../../stores/browserAgentActingStore";

// 按注册顺序记录（事件名常量来自 src/generated，codegen 前可能尚未生成）。
const handlers: { name: unknown; handler: (e: { payload: unknown }) => void }[] = [];
const unlisten = vi.fn();
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn((name: unknown, handler: (e: { payload: unknown }) => void) => {
    handlers.push({ name, handler });
    return Promise.resolve(unlisten);
  }),
}));

import { useBrowserAgentActingEvents } from "./useBrowserAgentActingEvents";

const onStarted = vi.fn();
const onStep = vi.fn();
const onEnded = vi.fn();
const dismiss = vi.fn();

const ORDER = [
  EVENT.HOST.BROWSER_TAB_AGENT_ACTING_STARTED,
  EVENT.HOST.BROWSER_TAB_AGENT_ACTING_STEP,
  EVENT.HOST.BROWSER_TAB_AGENT_ACTING_ENDED,
];

function emit(index: number, payload: unknown) {
  expect(handlers[index]?.name).toBe(ORDER[index]);
  handlers[index]?.handler({ payload });
}

beforeEach(() => {
  handlers.length = 0;
  for (const fn of [unlisten, onStarted, onStep, onEnded, dismiss]) fn.mockClear();
  useBrowserAgentActingStore.setState({ byTab: {}, onStarted, onStep, onEnded, dismiss });
});

describe("useBrowserAgentActingEvents", () => {
  it("三个事件分别转给 onStarted / onStep / onEnded", () => {
    renderHook(() => useBrowserAgentActingEvents());
    const started = { tab_id: "t", thread_id: "th" };
    const step = { ...started, step: "click" };
    const ended = { ...started, reason: "done" };
    expect(handlers).toHaveLength(3);
    emit(0, started);
    emit(1, step);
    emit(2, ended);
    expect(onStarted).toHaveBeenCalledWith(started);
    expect(onStep).toHaveBeenCalledWith(step);
    expect(onEnded).toHaveBeenCalledWith(ended);
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("took_over 结束后直接 dismiss，不留结束提示", () => {
    renderHook(() => useBrowserAgentActingEvents());
    const ended = { tab_id: "t", thread_id: "th", reason: "took_over" };
    emit(2, ended);
    expect(onEnded).toHaveBeenCalledWith(ended);
    expect(dismiss).toHaveBeenCalledWith("t");
  });

  it("卸载时退订全部三个事件", async () => {
    const { unmount } = renderHook(() => useBrowserAgentActingEvents());
    expect(handlers).toHaveLength(3);
    unmount();
    await Promise.resolve();
    await Promise.resolve();
    expect(unlisten).toHaveBeenCalledTimes(3);
  });
});
