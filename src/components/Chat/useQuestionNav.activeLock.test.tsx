// @vitest-environment jsdom
/**
 * 导航跳转的落点与高亮（11-21 dev 验收不过的缺陷 1）：
 * - 贴底时点窗口外的问题：移窗挂上后即时落位，高亮对准点的那条；
 * - 目标在末尾附近、scrollTop 被钳住时，高亮不退回到上一条；
 * - 落定后上方插入历史（锚点补偿后目标不动），高亮仍对准、不再发第二次程序化滚动；
 * - 用户自己滚走或跳转被撤销后，回到按滚动位置推算；
 * - 切换行跳转（缺陷 3）：分割线落在视口顶部并闪现，高亮是它下方那条问题。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../stores/chatStore";
import { FIND_ACTIVE_ATTR } from "../../features/conversation-find/constants";
import { MODEL_SWITCH_DIVIDER_ATTR } from "../../features/chat/question-nav/jumpTarget";
import { JUMP_HIGHLIGHT_ATTR, JUMP_HIGHLIGHT_KIND } from "../../features/jump-highlight/constants";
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

const CLIENT_HEIGHT = 200;
const SCROLL_HEIGHT = 3200;
const MAX_SCROLL_TOP = SCROLL_HEIGHT - CLIENT_HEIGHT;

interface Rect {
  top: number;
}

/**
 * 滚动容器顶边在视口 0；scrollTo 按目标移动所有轮次并钳在 [0, MAX_SCROLL_TOP]，
 * 模拟浏览器即时滚动与底部钳制。
 */
function setup(extra: Partial<UseQuestionNavOpts>, turns: RenderTurn[], renderedTurns = turns) {
  const content = document.createElement("div");
  const scrollBox = document.createElement("div");
  scrollBox.appendChild(content);
  document.body.appendChild(scrollBox);
  setNumber(scrollBox, "scrollHeight", SCROLL_HEIGHT);
  setNumber(scrollBox, "clientHeight", CLIENT_HEIGHT);
  setNumber(scrollBox, "scrollTop", MAX_SCROLL_TOP);
  scrollBox.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  const rects = new Map<string, Rect>();
  const scrollBy = (delta: number) => {
    scrollBox.scrollTop -= delta;
    for (const rect of rects.values()) rect.top += delta;
  };
  const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
    const next = Math.max(0, Math.min(MAX_SCROLL_TOP, top ?? 0));
    scrollBy(scrollBox.scrollTop - next);
  });
  scrollBox.scrollTo = scrollTo as unknown as typeof scrollBox.scrollTo;
  const addRound = (turnId: string, top: number, where: "append" | "prepend" = "append") => {
    const rect = { top };
    rects.set(turnId, rect);
    const round = document.createElement("div");
    round.dataset.roundId = turnId;
    const wrapper = document.createElement("div");
    const bubble = document.createElement("div");
    bubble.dataset.anchorRole = "user";
    wrapper.appendChild(bubble);
    round.appendChild(wrapper);
    round.getBoundingClientRect = () => ({ top: rect.top }) as DOMRect;
    if (where === "prepend") content.prepend(round);
    else content.appendChild(round);
    return round;
  };
  const hook = renderHook(
    (props: Pick<UseQuestionNavOpts, "turns" | "renderedTurns">) =>
      useQuestionNav({
        ...props,
        scrollContainerRef: { current: scrollBox },
        contentRef: { current: content },
        ...extra,
      }),
    { initialProps: { turns, renderedTurns } },
  );
  /** 用户自己滚动 delta（正值向上看更早的内容），并跑完 scroll 引起的当前项推算。 */
  const userScroll = (delta: number) => {
    scrollBy(delta);
    act(() => {
      scrollBox.dispatchEvent(new Event("scroll"));
    });
    flushRaf();
  };
  return { ...hook, content, scrollBox, scrollTo, addRound, rects, userScroll };
}

const [U1, U2, U3, U4] = ["u1", "u2", "u3", "u4"].map(makeTurn);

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

describe("useQuestionNav 跳转落点与高亮锁", () => {
  it("贴底时点窗口外的问题：移窗挂上后即时落位，高亮对准目标，后续 scroll 不改回去", () => {
    const revealRound = vi.fn(() => true);
    const nav = setup({ revealRound }, [U1, U2, U3, U4], [U3, U4]);
    nav.addRound("u3", -100);
    nav.addRound("u4", 50);
    flushRaf();
    expect(nav.result.current.activeIdx).toBe(2);

    act(() => void nav.result.current.scrollToQuestion(0));
    // 点击即锁定：加载层期间导航高亮已是点的那条，不停在原处。
    expect(nav.result.current.activeIdx).toBe(0);
    flushRaf();
    flushRaf();
    expect(revealRound).toHaveBeenCalledWith("u1");

    // 窗口移过去：目标挂在上方（视口坐标 -300），视口还在底部。
    nav.addRound("u2", -200, "prepend");
    nav.addRound("u1", -300, "prepend");
    nav.rerender({ turns: [U1, U2, U3, U4], renderedTurns: [U1, U2, U3, U4] });
    flushRaf();
    flushRaf();

    expect(nav.scrollTo).toHaveBeenCalledTimes(1);
    expect(nav.scrollTo).toHaveBeenCalledWith({ top: MAX_SCROLL_TOP - 300, behavior: "auto" });
    expect(nav.rects.get("u1")?.top).toBe(0);
    act(() => {
      nav.scrollBox.dispatchEvent(new Event("scroll"));
    });
    flushRaf();
    expect(nav.result.current.activeIdx).toBe(0);
  });

  it("目标在末尾附近、scrollTop 被钳在底部：高亮仍是点的那条，用户滚走后才按位置推算", () => {
    const nav = setup({}, [U1, U2, U3]);
    nav.addRound("u1", -500);
    nav.addRound("u2", -100);
    nav.addRound("u3", 100);
    flushRaf();
    expect(nav.result.current.activeIdx).toBe(1);

    act(() => void nav.result.current.scrollToQuestion(2));
    expect(nav.scrollTo).toHaveBeenCalledWith({ top: MAX_SCROLL_TOP + 100, behavior: "auto" });
    // 钳在底部：u3 顶边停在 100，按位置推算会得到 u2。
    expect(nav.rects.get("u3")?.top).toBe(100);
    act(() => {
      nav.scrollBox.dispatchEvent(new Event("scroll"));
    });
    flushRaf();
    expect(nav.result.current.activeIdx).toBe(2);

    nav.userScroll(50);
    expect(nav.result.current.activeIdx).toBe(1);
  });

  it("落定后上方插入历史（锚点补偿后目标不动）：高亮仍对准，不再发第二次程序化滚动", () => {
    const nav = setup({}, [U2, U3, U4]);
    nav.addRound("u2", -400);
    nav.addRound("u3", -100);
    nav.addRound("u4", 120);
    flushRaf();

    act(() => void nav.result.current.scrollToQuestion(2));
    expect(nav.rects.get("u4")?.top).toBe(120);

    // 补页前插 u1：PrependScrollAnchor 补偿后视口内的轮次位置不变。
    nav.addRound("u1", -900, "prepend");
    nav.rerender({ turns: [U1, U2, U3, U4], renderedTurns: [U1, U2, U3, U4] });
    act(() => {
      nav.scrollBox.dispatchEvent(new Event("scroll"));
    });
    flushRaf();

    expect(nav.result.current.questions.map((q) => q.turnId)).toEqual(["u1", "u2", "u3", "u4"]);
    expect(nav.result.current.activeIdx).toBe(3);
    expect(nav.scrollTo).toHaveBeenCalledTimes(1);
  });

  it("持有被撤销（用户滚动 / 新发送）：立即解锁，按滚动位置推算", () => {
    let cancel = () => {};
    const onBeforeNavigate = vi.fn((onCancel?: () => void) => {
      cancel = onCancel ?? cancel;
      return () => {};
    });
    const nav = setup({ onBeforeNavigate }, [U1, U2, U3]);
    nav.addRound("u1", -500);
    nav.addRound("u2", -100);
    nav.addRound("u3", 100);
    flushRaf();

    act(() => void nav.result.current.scrollToQuestion(2));
    expect(nav.result.current.activeIdx).toBe(2);
    act(() => cancel());
    flushRaf();
    expect(nav.result.current.activeIdx).toBe(1);
  });
});

describe("useQuestionNav 切换行跳转", () => {
  it("分割线滚到视口顶部并闪现（不是问题气泡），高亮是切换行下方那条问题", () => {
    const nav = setup({}, [U1, U2, U3]);
    nav.addRound("u1", -500);
    const round = nav.addRound("u2", 300);
    nav.addRound("u3", 900);
    const divider = document.createElement("div");
    divider.setAttribute(MODEL_SWITCH_DIVIDER_ATTR, "");
    round.prepend(divider);
    const bubble = round.querySelector<HTMLElement>("[data-anchor-role='user']")!;
    nav.scrollBox.scrollTop = 1000;
    flushRaf();

    act(() => void nav.result.current.scrollToQuestion(1, "modelSwitch"));
    expect(nav.scrollTo).toHaveBeenCalledWith({ top: 1300, behavior: "auto" });
    expect(nav.rects.get("u2")?.top).toBe(0);
    expect(divider.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.SURFACE);
    expect(divider.hasAttribute(FIND_ACTIVE_ATTR)).toBe(false);
    expect(bubble.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
    act(() => {
      nav.scrollBox.dispatchEvent(new Event("scroll"));
    });
    flushRaf();
    expect(nav.result.current.activeIdx).toBe(1);
  });
});
