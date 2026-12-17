// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatScroll } from "./useChatScroll";

type RafCallback = FrameRequestCallback;

let rafCallbacks: RafCallback[] = [];

function flushRaf() {
  const pending = [...rafCallbacks];
  rafCallbacks = [];
  act(() => pending.forEach((callback) => callback(0)));
}

function attachScroller(
  result: { current: ReturnType<typeof useChatScroll> },
  metrics: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  const scroller = document.createElement("div");
  const end = document.createElement("div");
  Object.defineProperty(scroller, "scrollHeight", {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  Object.defineProperty(scroller, "clientHeight", {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  scroller.scrollTop = metrics.scrollTop;
  end.scrollIntoView = vi.fn();
  result.current.scrollContainerRef.current = scroller;
  result.current.messagesEndRef.current = end;
  document.body.append(scroller, end);
  const bottom = () => metrics.scrollHeight - metrics.clientHeight;
  return { scroller, end, metrics, bottom };
}

function scrollTo(scroller: HTMLElement, top: number) {
  scroller.scrollTop = top;
  act(() => {
    scroller.dispatchEvent(new Event("scroll"));
  });
}

beforeEach(() => {
  rafCallbacks = [];
  vi.stubGlobal("requestAnimationFrame", (callback: RafCallback) => {
    rafCallbacks.push(callback);
    return rafCallbacks.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("useChatScroll tab restore", () => {
  it("新用户轮次出现时把用户气泡置顶并停止强制贴底", () => {
    const { result, rerender } = renderHook(
      ({ latestUserTurnId }: { latestUserTurnId: string | null }) =>
        useChatScroll({
          enabled: true,
          contentVersion: [latestUserTurnId],
          isStreaming: true,
          latestUserTurnId,
        }),
      { initialProps: { latestUserTurnId: null as string | null } },
    );
    const { scroller } = attachScroller(result, {
      scrollHeight: 900,
      clientHeight: 300,
      scrollTop: 20,
    });
    scroller.getBoundingClientRect = () => ({ top: 100 }) as unknown as DOMRect;
    const user = document.createElement("div");
    user.dataset.turnId = "new-user";
    user.dataset.anchorRole = "user";
    user.getBoundingClientRect = () => ({ top: 250 }) as unknown as DOMRect;
    scroller.appendChild(user);
    flushRaf();
    scroller.scrollTop = 20;

    rerender({ latestUserTurnId: "new-user" });
    flushRaf();

    expect(scroller.scrollTop).toBe(170);
    expect(scroller.scrollTop).not.toBe(600);
  });

  it("置顶对齐整轮顶部，画在气泡上方的模型切换分割线不被滚出视口", () => {
    const { result, rerender } = renderHook(
      ({ latestUserTurnId }: { latestUserTurnId: string | null }) =>
        useChatScroll({
          enabled: true,
          contentVersion: [latestUserTurnId],
          isStreaming: true,
          latestUserTurnId,
        }),
      { initialProps: { latestUserTurnId: null as string | null } },
    );
    const { scroller } = attachScroller(result, {
      scrollHeight: 900,
      clientHeight: 300,
      scrollTop: 20,
    });
    scroller.getBoundingClientRect = () => ({ top: 100 }) as unknown as DOMRect;
    const round = document.createElement("div");
    round.dataset.roundId = "new-user";
    round.getBoundingClientRect = () => ({ top: 210 }) as unknown as DOMRect;
    const divider = document.createElement("div");
    const lead = document.createElement("div");
    lead.getBoundingClientRect = () => ({ top: 250 }) as unknown as DOMRect;
    const user = document.createElement("div");
    user.dataset.turnId = "new-user";
    user.dataset.anchorRole = "user";
    lead.appendChild(user);
    round.append(divider, lead);
    scroller.appendChild(round);
    flushRaf();
    scroller.scrollTop = 20;

    rerender({ latestUserTurnId: "new-user" });
    flushRaf();

    expect(scroller.scrollTop).toBe(130);
  });

  it("拖滚动条离开底部后内容变化不再强制贴底", () => {
    const { result, rerender } = renderHook(
      ({ enabled, version }: { enabled: boolean; version: number }) =>
        useChatScroll({ enabled, contentVersion: [version], isStreaming: false }),
      { initialProps: { enabled: false, version: 1 } },
    );
    const { scroller } = attachScroller(result, {
      scrollHeight: 3000,
      clientHeight: 300,
      scrollTop: 2700,
    });
    rerender({ enabled: true, version: 1 });
    flushRaf();

    act(() => {
      scroller.dispatchEvent(new Event("pointerdown"));
    });
    scrollTo(scroller, 400);

    rerender({ enabled: true, version: 2 });
    flushRaf();
    expect(scroller.scrollTop).toBe(400);
  });

  it("没有用户输入的 scroll 事件（尺寸收缩、窗口失焦重排）不锁定贴底", () => {
    const { result, rerender } = renderHook(
      ({ version }: { version: number }) =>
        useChatScroll({ enabled: true, contentVersion: [version], isStreaming: true }),
      { initialProps: { version: 1 } },
    );
    const { scroller, bottom } = attachScroller(result, {
      scrollHeight: 3000,
      clientHeight: 300,
      scrollTop: 2700,
    });
    rerender({ version: 1 });
    flushRaf();

    scrollTo(scroller, 1200);

    rerender({ version: 2 });
    flushRaf();
    expect(scroller.scrollTop).toBe(bottom());
  });

  it("切回应用时仍在跟随就补一次贴底", () => {
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useChatScroll({ enabled, contentVersion: [1], isStreaming: true }),
      { initialProps: { enabled: false } },
    );
    const { scroller, metrics, bottom } = attachScroller(result, {
      scrollHeight: 900,
      clientHeight: 300,
      scrollTop: 600,
    });
    rerender({ enabled: true });
    flushRaf();

    metrics.scrollHeight = 2400;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(scroller.scrollTop).toBe(bottom());
  });

  it("lockAutoScroll 让紧随其后的内容变化不贴底", () => {
    const { result, rerender } = renderHook(
      ({ version }: { version: number }) =>
        useChatScroll({ enabled: true, contentVersion: [version], isStreaming: false }),
      { initialProps: { version: 1 } },
    );
    const { scroller, metrics } = attachScroller(result, {
      scrollHeight: 900,
      clientHeight: 300,
      scrollTop: 600,
    });
    rerender({ version: 1 });
    flushRaf();

    act(() => result.current.lockAutoScroll());
    scroller.scrollTop = 100;
    metrics.scrollHeight = 1500;
    rerender({ version: 2 });
    flushRaf();
    expect(scroller.scrollTop).toBe(100);
  });

  it("切回仍在跟流的标签时贴底，不还原旧的绝对 scrollTop", () => {
    const { result, rerender } = renderHook(
      ({ enabled, version }: { enabled: boolean; version: number }) =>
        useChatScroll({
          enabled,
          contentVersion: [version],
          isStreaming: true,
        }),
      { initialProps: { enabled: false, version: 1 } },
    );

    const first = attachScroller(result, { scrollHeight: 400, clientHeight: 200, scrollTop: 200 });
    rerender({ enabled: true, version: 1 });

    rerender({ enabled: false, version: 1 });

    const second = attachScroller(result, { scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    rerender({ enabled: true, version: 2 });

    expect(second.scroller.scrollTop).toBe(second.bottom());
    expect(second.scroller.scrollTop).not.toBe(first.metrics.scrollTop);
  });

  it("用户已上翻时切回仍停在原来的位置", () => {
    const { result, rerender } = renderHook(
      ({ enabled, version }: { enabled: boolean; version: number }) =>
        useChatScroll({
          enabled,
          contentVersion: [version],
          isStreaming: true,
        }),
      { initialProps: { enabled: false, version: 1 } },
    );

    const first = attachScroller(result, { scrollHeight: 400, clientHeight: 200, scrollTop: 0 });
    rerender({ enabled: true, version: 1 });
    flushRaf();
    first.scroller.scrollTop = 0;
    act(() => {
      first.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
    });

    rerender({ enabled: false, version: 1 });

    const second = attachScroller(result, { scrollHeight: 800, clientHeight: 200, scrollTop: 40 });
    rerender({ enabled: true, version: 2 });
    flushRaf();

    expect(second.scroller.scrollTop).toBe(0);
  });

  it("切走时容器已 display:none（scrollTop 读成 0）仍还原到切走前的位置", () => {
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useChatScroll({ enabled, contentVersion: [1], isStreaming: false }),
      { initialProps: { enabled: false } },
    );
    const { scroller } = attachScroller(result, {
      scrollHeight: 3000,
      clientHeight: 300,
      scrollTop: 2700,
    });
    rerender({ enabled: true });
    flushRaf();
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
    });
    scrollTo(scroller, 1200);

    scroller.scrollTop = 0;
    rerender({ enabled: false });
    rerender({ enabled: true });
    flushRaf();

    expect(scroller.scrollTop).toBe(1200);
  });

  it("历史加载出的用户轮次（非流式）不置顶，照常贴底", () => {
    const { result, rerender } = renderHook(
      ({ latestUserTurnId }: { latestUserTurnId: string | null }) =>
        useChatScroll({
          enabled: true,
          contentVersion: [latestUserTurnId],
          isStreaming: false,
          latestUserTurnId,
        }),
      { initialProps: { latestUserTurnId: null as string | null } },
    );
    const { scroller, bottom } = attachScroller(result, {
      scrollHeight: 900,
      clientHeight: 300,
      scrollTop: 20,
    });
    const user = document.createElement("div");
    user.dataset.turnId = "loaded-user";
    user.dataset.anchorRole = "user";
    scroller.appendChild(user);
    flushRaf();
    scroller.scrollTop = 20;

    rerender({ latestUserTurnId: "loaded-user" });
    flushRaf();

    expect(scroller.scrollTop).toBe(bottom());
  });

  it("贴底状态下尺寸变化同步贴底（不留容差），用户上翻后不再补", () => {
    let onResize: () => void = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          onResize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useChatScroll({ enabled, contentVersion: [1], isStreaming: false }),
      { initialProps: { enabled: false } },
    );
    const { scroller, metrics, bottom } = attachScroller(result, {
      scrollHeight: 300,
      clientHeight: 300,
      scrollTop: 0,
    });
    rerender({ enabled: true });
    flushRaf();

    metrics.scrollHeight = 312;
    act(() => onResize());
    expect(scroller.scrollTop).toBe(bottom());

    metrics.scrollHeight = 2000;
    act(() => onResize());
    expect(scroller.scrollTop).toBe(bottom());

    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
    });
    scrollTo(scroller, 200);
    metrics.scrollHeight = 2400;
    act(() => onResize());
    expect(scroller.scrollTop).toBe(200);
  });
});

describe("useChatScroll 贴底合帧", () => {
  it("同一帧内多次内容变化只排一次贴底", () => {
    const { result, rerender } = renderHook(
      ({ enabled, version }: { enabled: boolean; version: number }) =>
        useChatScroll({ enabled, contentVersion: [version], isStreaming: true }),
      { initialProps: { enabled: false, version: 0 } },
    );
    const { scroller, metrics, bottom } = attachScroller(result, {
      scrollHeight: 1000,
      clientHeight: 300,
      scrollTop: 700,
    });
    rerender({ enabled: true, version: 0 });
    flushRaf();

    rafCallbacks = [];
    metrics.scrollHeight = 1200;
    rerender({ enabled: true, version: 1 });
    rerender({ enabled: true, version: 2 });
    rerender({ enabled: true, version: 3 });
    expect(rafCallbacks).toHaveLength(1);

    flushRaf();
    expect(scroller.scrollTop).toBe(bottom());

    rerender({ enabled: true, version: 4 });
    expect(rafCallbacks).toHaveLength(1);
  });
});
