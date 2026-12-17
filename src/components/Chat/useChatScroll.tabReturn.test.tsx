// @vitest-environment jsdom
/**
 * 切走再切回对话标签（用户 11-25 报回归）：标签在后台时收到消息开始流式（对话间消息、定时任务），
 * 切回时这一轮不是「刚发送」，不能把用户气泡置顶；原本在底部的照常贴底，原本上翻的停在原处。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatScroll } from "./useChatScroll";

let rafCallbacks: FrameRequestCallback[] = [];

function flushRaf(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    const pending = [...rafCallbacks];
    rafCallbacks = [];
    act(() => pending.forEach((callback) => callback(0)));
  }
}

interface Props {
  enabled: boolean;
  latestUserTurnId: string | null;
  isStreaming: boolean;
  version: number;
}

function mount() {
  return renderHook(
    ({ enabled, latestUserTurnId, isStreaming, version }: Props) =>
      useChatScroll({
        enabled,
        contentVersion: [version],
        isStreaming,
        latestUserTurnId,
      }),
    {
      initialProps: { enabled: false, latestUserTurnId: "u1", isStreaming: false, version: 1 },
    },
  );
}

/** 容器顶边 100px；两个用户气泡，u2 顶边在 250px（若被置顶会把 scrollTop 加 150）。 */
function attach(result: { current: ReturnType<typeof useChatScroll> }) {
  const metrics = { scrollHeight: 3000, clientHeight: 300 };
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "scrollHeight", { get: () => metrics.scrollHeight });
  Object.defineProperty(scroller, "clientHeight", { get: () => metrics.clientHeight });
  scroller.getBoundingClientRect = () => ({ top: 100 }) as unknown as DOMRect;
  for (const [id, top] of [
    ["u1", -900],
    ["u2", 250],
  ] as const) {
    const bubble = document.createElement("div");
    bubble.dataset.turnId = id;
    bubble.dataset.anchorRole = "user";
    bubble.getBoundingClientRect = () => ({ top }) as unknown as DOMRect;
    scroller.appendChild(bubble);
  }
  result.current.scrollContainerRef.current = scroller;
  document.body.append(scroller);
  return { scroller, metrics, bottom: () => metrics.scrollHeight - metrics.clientHeight };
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

describe("useChatScroll 切回标签时后台开始的流式轮次", () => {
  it("原本在底部：切回后仍贴底，不把后台开始的用户气泡置顶", () => {
    const view = mount();
    const { scroller, metrics, bottom } = attach(view.result);
    view.rerender({ enabled: true, latestUserTurnId: "u1", isStreaming: false, version: 1 });
    flushRaf();
    expect(scroller.scrollTop).toBe(bottom());

    view.rerender({ enabled: false, latestUserTurnId: "u1", isStreaming: false, version: 1 });
    // 后台收到消息开始流式；视图隐藏（display:none）时 scrollTop 读成 0。
    view.rerender({ enabled: false, latestUserTurnId: "u2", isStreaming: true, version: 2 });
    metrics.scrollHeight = 3600;
    scroller.scrollTop = 0;

    view.rerender({ enabled: true, latestUserTurnId: "u2", isStreaming: true, version: 2 });
    flushRaf();
    expect(scroller.scrollTop).toBe(bottom());

    // 切回后这一轮继续流式长高：仍然跟着贴底。
    metrics.scrollHeight = 4200;
    view.rerender({ enabled: true, latestUserTurnId: "u2", isStreaming: true, version: 3 });
    flushRaf();

    expect(scroller.scrollTop).toBe(bottom());
  });

  it("原本已上翻：切回后停在原来的位置", () => {
    const view = mount();
    const { scroller, metrics } = attach(view.result);
    view.rerender({ enabled: true, latestUserTurnId: "u1", isStreaming: false, version: 1 });
    flushRaf();
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
      scroller.scrollTop = 1200;
      scroller.dispatchEvent(new Event("scroll"));
    });

    view.rerender({ enabled: false, latestUserTurnId: "u1", isStreaming: false, version: 1 });
    view.rerender({ enabled: false, latestUserTurnId: "u2", isStreaming: true, version: 2 });
    metrics.scrollHeight = 3600;
    scroller.scrollTop = 0;

    view.rerender({ enabled: true, latestUserTurnId: "u2", isStreaming: true, version: 2 });
    flushRaf();

    expect(scroller.scrollTop).toBe(1200);
  });

  it("活动中刚发送的轮次照常置顶", () => {
    const view = mount();
    const { scroller } = attach(view.result);
    view.rerender({ enabled: true, latestUserTurnId: "u1", isStreaming: false, version: 1 });
    flushRaf();
    scroller.scrollTop = 2000;

    view.rerender({ enabled: true, latestUserTurnId: "u2", isStreaming: true, version: 2 });
    flushRaf();

    expect(scroller.scrollTop).toBe(2150);
  });

  it("刚发送但气泡一直没挂上：放弃置顶，之后的内容变化照常贴底", () => {
    const view = mount();
    const { scroller, metrics, bottom } = attach(view.result);
    view.rerender({ enabled: true, latestUserTurnId: "u1", isStreaming: false, version: 1 });
    flushRaf();

    view.rerender({ enabled: true, latestUserTurnId: "missing", isStreaming: true, version: 2 });
    flushRaf();
    metrics.scrollHeight = 3600;
    view.rerender({ enabled: true, latestUserTurnId: "missing", isStreaming: true, version: 3 });
    flushRaf();

    expect(scroller.scrollTop).toBe(bottom());
  });
});
