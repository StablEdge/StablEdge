// @vitest-environment jsdom
/**
 * 问题导航定位对自动贴底的持有（navigationHold）：定位自己引起的、落在底部容差内的 scroll
 * 不解锁；用户自己滚动、开始新的流式输出时撤销并通知发起方；交还后恢复原有几何规则。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatScroll } from "./useChatScroll";

let rafCallbacks: FrameRequestCallback[] = [];

function flushRaf() {
  const pending = [...rafCallbacks];
  rafCallbacks = [];
  act(() => pending.forEach((callback) => callback(0)));
}

interface Metrics {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
}

function attachScroller(result: { current: ReturnType<typeof useChatScroll> }, metrics: Metrics) {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "scrollHeight", {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  Object.defineProperty(scroller, "clientHeight", {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  scroller.scrollTop = metrics.scrollTop;
  result.current.scrollContainerRef.current = scroller;
  result.current.messagesEndRef.current = document.createElement("div");
  document.body.append(scroller);
  const bottom = () => metrics.scrollHeight - metrics.clientHeight;
  return { scroller, bottom };
}

/** 程序化滚动：只改位置并派发 scroll，不带任何用户输入事件。 */
function scrollTo(scroller: HTMLElement, top: number) {
  scroller.scrollTop = top;
  act(() => {
    scroller.dispatchEvent(new Event("scroll"));
  });
}

interface HookProps {
  enabled: boolean;
  version: number;
  isStreaming: boolean;
}

const IDLE: HookProps = { enabled: true, version: 1, isStreaming: false };

/** 停在长对话底部、正在跟随的对话区。先停用再启用，监听才会绑到挂上的滚动容器。 */
function renderAtBottom() {
  const metrics: Metrics = { scrollHeight: 3000, clientHeight: 300, scrollTop: 2700 };
  const hook = renderHook(
    ({ enabled, version, isStreaming }: HookProps) =>
      useChatScroll({ enabled, contentVersion: [version], isStreaming }),
    { initialProps: { ...IDLE, enabled: false } },
  );
  const { scroller, bottom } = attachScroller(hook.result, metrics);
  hook.rerender(IDLE);
  flushRaf();
  /** 内容长高并提交一次（流式出字 / 补页合并）。 */
  const grow = (props: Partial<HookProps> = {}) => {
    metrics.scrollHeight += 200;
    hook.rerender({ ...IDLE, version: metrics.scrollHeight, ...props });
    flushRaf();
  };
  return { ...hook, scroller, bottom, grow };
}

beforeEach(() => {
  rafCallbacks = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    rafCallbacks.push(callback);
    return rafCallbacks.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("useChatScroll 导航持有", () => {
  // 问题 1：停在底部点倒数第二轮，平滑滚动的头几帧还在底部容差内，旧逻辑据此解锁，随后被拉回底部。
  it("持有期间底部容差内的 scroll 不解锁，内容变化不把定位拉回底部", () => {
    const { result, scroller, grow } = renderAtBottom();
    act(() => void result.current.lockAutoScroll(vi.fn()));

    scrollTo(scroller, 2690);
    scrollTo(scroller, 2200);
    grow();

    expect(scroller.scrollTop).toBe(2200);
  });

  // 问题 2 的竞态：补页合并排下的贴底帧排在定位之后执行，旧逻辑执行时不复核锁。
  it("排队中的跟随贴底在执行时复核锁，不覆盖刚落下的定位", () => {
    const { result, rerender, scroller } = renderAtBottom();
    rerender({ ...IDLE, version: 2 });
    act(() => void result.current.lockAutoScroll(vi.fn()));
    scroller.scrollTop = 1000;

    flushRaf();

    expect(scroller.scrollTop).toBe(1000);
  });

  it("用户自己滚动撤销持有并通知放弃待定位；滚回底部后恢复跟随", () => {
    const { result, scroller, bottom, grow } = renderAtBottom();
    const onCancel = vi.fn();
    act(() => void result.current.lockAutoScroll(onCancel));
    scrollTo(scroller, 1500);

    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    scrollTo(scroller, bottom());
    grow();

    expect(scroller.scrollTop).toBe(bottom());
  });

  it("开始新的流式输出撤销持有；视口仍在底部附近就恢复跟随", () => {
    const { result, rerender, scroller, bottom, grow } = renderAtBottom();
    const onCancel = vi.fn();
    act(() => void result.current.lockAutoScroll(onCancel));
    scrollTo(scroller, bottom() - 10);

    rerender({ ...IDLE, isStreaming: true });
    expect(onCancel).toHaveBeenCalledTimes(1);
    grow({ isStreaming: true });

    expect(scroller.scrollTop).toBe(bottom());
  });

  it("定位结束交还持有后照原规则：底部容差内的 scroll 解锁，不通知发起方", () => {
    const { result, scroller, bottom, grow } = renderAtBottom();
    const onCancel = vi.fn();
    let release = () => {};
    act(() => {
      release = result.current.lockAutoScroll(onCancel);
    });
    release();

    scrollTo(scroller, bottom() - 10);
    grow();

    expect(scroller.scrollTop).toBe(bottom());
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("不带 onCancel 的锁定（对话内查找定位）不持有，底部容差内的 scroll 照常解锁", () => {
    const { result, scroller, bottom, grow } = renderAtBottom();
    act(() => void result.current.lockAutoScroll());

    scrollTo(scroller, bottom() - 10);
    grow();

    expect(scroller.scrollTop).toBe(bottom());
  });
});
