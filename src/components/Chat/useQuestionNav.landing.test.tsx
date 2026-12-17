// @vitest-environment jsdom
/**
 * 问题导航跳到未挂载轮次的落定（useJumpLanding）与对自动贴底持有的交还。
 * 问题 2：贴底时窗口被从顶部裁过，补页前插的页落在窗口外，旧逻辑等不到目标挂载、加载完不跳。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../stores/chatStore";
import { FIND_ACTIVE_ATTR } from "../../features/conversation-find/constants";
import { USER_BUBBLE_SURFACE_ATTR } from "../../features/chat/question-nav/jumpTarget";
import {
  JUMP_HIGHLIGHT_ATTR,
  JUMP_HIGHLIGHT_DURATION_VAR,
  JUMP_HIGHLIGHT_KIND,
} from "../../features/jump-highlight/constants";
import { useQuestionNav, type UseQuestionNavOpts } from "./useQuestionNav";

class ResizeObserverMock {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

let nextRafId = 1;
let rafCallbacks = new Map<number, FrameRequestCallback>();

function queueRaf(callback: FrameRequestCallback) {
  const id = nextRafId++;
  rafCallbacks.set(id, callback);
  return id;
}
const cancelRaf = (id: number) => rafCallbacks.delete(id);

function flushRaf() {
  const callbacks = [...rafCallbacks.values()];
  rafCallbacks.clear();
  act(() => callbacks.forEach((callback) => callback(0)));
}

function setNumber(target: object, key: string, value: number) {
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
}

function makeTurn(id: string): RenderTurn {
  return {
    turnId: id,
    role: "user",
    createdAt: 1,
    endedAt: 1,
    userText: id,
    parts: [],
    toolCalls: [],
  };
}

/** 轮次容器 > 吸顶容器 > 用户气泡 > 圆角面板；`top` 读的是当前值，便于模拟挂载后高度还在变。 */
function makeRound(turnId: string, rect: { top: number }) {
  const round = document.createElement("div");
  round.dataset.roundId = turnId;
  const wrapper = document.createElement("div");
  const bubble = document.createElement("div");
  bubble.dataset.anchorRole = "user";
  const surface = document.createElement("div");
  surface.setAttribute(USER_BUBBLE_SURFACE_ATTR, "");
  bubble.appendChild(surface);
  wrapper.appendChild(bubble);
  round.appendChild(wrapper);
  round.getBoundingClientRect = () => ({ top: rect.top }) as DOMRect;
  return { round, bubble, surface };
}

function makeScrollBox() {
  const content = document.createElement("div");
  const scrollBox = document.createElement("div");
  scrollBox.appendChild(content);
  document.body.appendChild(scrollBox);
  setNumber(scrollBox, "scrollHeight", 800);
  setNumber(scrollBox, "clientHeight", 200);
  setNumber(scrollBox, "scrollTop", 0);
  scrollBox.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  const scrollTo = vi.fn();
  scrollBox.scrollTo = scrollTo as typeof scrollBox.scrollTo;
  return { content, scrollBox, scrollTo };
}

type NavProps = Pick<UseQuestionNavOpts, "turns" | "renderedTurns">;

function renderNav(extra: Partial<UseQuestionNavOpts>, initialProps: NavProps) {
  const box = makeScrollBox();
  const hook = renderHook(
    (props: NavProps) =>
      useQuestionNav({
        ...props,
        scrollContainerRef: { current: box.scrollBox },
        contentRef: { current: box.content },
        ...extra,
      }),
    { initialProps },
  );
  return { ...box, ...hook };
}

const U1 = makeTurn("u1");
const U2 = makeTurn("u2");
const U3 = makeTurn("u3");
/** 服务端给的全部问题锚点：导航列出整条对话，与已加载的数据无关。 */
const ANCHORS = ["u1", "u2", "u3"].map((turnId, index) => ({
  turnId,
  content: turnId,
  seqNo: index + 1,
}));

beforeEach(() => {
  nextRafId = 1;
  rafCallbacks = new Map();
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  vi.stubGlobal("requestAnimationFrame", vi.fn(queueRaf));
  vi.stubGlobal("cancelAnimationFrame", vi.fn(cancelRaf));
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("useQuestionNav 待定位落定", () => {
  it("补页带来的目标落在窗口外时移窗挂上，挂上后定位一次并闪现描边", () => {
    const onRequestQuestionFocus = vi.fn();
    let loaded = false;
    const revealRound = vi.fn(() => loaded);
    const nav = renderNav(
      { questionAnchors: ANCHORS, onRequestQuestionFocus, revealRound },
      { turns: [U2, U3], renderedTurns: [U3] },
    );

    act(() => void nav.result.current.scrollToQuestion(0));
    flushRaf(); // 补页请求隔两帧、等加载层画出来才发（useJumpSettle）。
    flushRaf();
    expect(revealRound).toHaveBeenCalledWith("u1");
    expect(onRequestQuestionFocus).toHaveBeenCalledWith(ANCHORS[0]);

    // 补页合并完成：数据里有了目标，但窗口起点仍是裁剪后的 u3，渲染窗口没变。
    loaded = true;
    revealRound.mockClear();
    nav.rerender({ turns: [U1, U2, U3], renderedTurns: [U3] });
    flushRaf();
    expect(revealRound).toHaveBeenCalledWith("u1");

    const { round, bubble, surface } = makeRound("u1", { top: 400 });
    nav.content.appendChild(round);
    nav.rerender({ turns: [U1, U2, U3], renderedTurns: [U1, U2, U3] });
    flushRaf();
    flushRaf();

    expect(nav.scrollTo).toHaveBeenCalledTimes(1);
    expect(nav.scrollTo).toHaveBeenCalledWith({ top: 400, behavior: "auto" });
    expect(onRequestQuestionFocus).toHaveBeenLastCalledWith(null);
    // 底色高亮走公共跳转高亮，按面板方式打在圆角面板上；外层不闪、不带对话内查找的标记。
    expect(surface.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.SURFACE);
    expect(bubble.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
    expect(bubble.style.getPropertyValue(JUMP_HIGHLIGHT_DURATION_VAR)).toBe("");
    for (const node of [bubble, surface]) {
      expect(node.hasAttribute(FIND_ACTIVE_ATTR)).toBe(false);
    }
  });

  it("目标挂上后高度还在变（填充层校准），等位置稳定后只滚一次", () => {
    const revealRound = vi.fn(() => true);
    const nav = renderNav({ revealRound }, { turns: [U1, U2], renderedTurns: [U2] });
    act(() => void nav.result.current.scrollToQuestion(0));
    flushRaf();
    flushRaf();

    const rect = { top: 400 };
    nav.content.appendChild(makeRound("u1", rect).round);
    nav.rerender({ turns: [U1, U2], renderedTurns: [U1, U2] });
    flushRaf();
    rect.top = 600;
    setNumber(nav.scrollBox, "scrollHeight", 1000);
    flushRaf();
    expect(nav.scrollTo).not.toHaveBeenCalled();
    flushRaf();

    expect(nav.scrollTo).toHaveBeenCalledTimes(1);
    expect(nav.scrollTo).toHaveBeenCalledWith({ top: 600, behavior: "auto" });
  });

  it("等待期间持有被撤销（用户自己滚动）：放弃待定位，目标挂上后不再拉过去", async () => {
    let cancel = () => {};
    const onBeforeNavigate = vi.fn((onCancel?: () => void) => {
      cancel = onCancel ?? cancel;
    });
    const nav = renderNav(
      { onBeforeNavigate, revealRound: () => true },
      { turns: [U1, U2], renderedTurns: [U2] },
    );
    let settled = false;
    act(() => {
      void nav.result.current.scrollToQuestion(0)?.then(() => {
        settled = true;
      });
    });
    flushRaf();
    flushRaf();

    act(() => cancel());
    await act(async () => {
      await Promise.resolve();
    });
    expect(settled).toBe(true);

    nav.content.appendChild(makeRound("u1", { top: 400 }).round);
    nav.rerender({ turns: [U1, U2], renderedTurns: [U1, U2] });
    flushRaf();
    flushRaf();
    expect(nav.scrollTo).not.toHaveBeenCalled();
  });

  it("已挂载目标：滚动结束（scrollend）后才交还对自动贴底的持有", () => {
    const release = vi.fn();
    const nav = renderNav(
      { onBeforeNavigate: () => release },
      { turns: [U1], renderedTurns: [U1] },
    );
    nav.content.appendChild(makeRound("u1", { top: 120 }).round);

    act(() => void nav.result.current.scrollToQuestion(0));
    expect(nav.scrollTo).toHaveBeenCalledWith({ top: 120, behavior: "auto" });
    expect(release).not.toHaveBeenCalled();

    act(() => {
      nav.scrollBox.dispatchEvent(new Event("scrollend"));
    });
    expect(release).toHaveBeenCalledTimes(1);
  });
});
