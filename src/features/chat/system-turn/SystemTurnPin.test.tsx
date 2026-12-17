/**
 * 系统轮吸顶精简条：原位提示条滚过吸顶线才显示；点条展开原文浮层，Esc / 点外面 / 再点条 /
 * 本轮离开吸顶都收起。jsdom 不排版，按元素标记假装各自的位置。
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import type { RenderTurn } from "../../../entities/chat/types";
import {
  EN_COMBINED_WAKE,
  EN_QUESTION_WAKE,
  EN_SUBAGENT_WAKE,
} from "../../background-subagents/wakeTextTestFixtures";
import { useChatStore } from "../../../stores/chatStore";
import { scheduledDisplayContent } from "../../thread-schedule/scheduledTurnText";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "./constants";

vi.mock("../../../components/Chat/ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));

import { SystemTurnPin } from "./SystemTurnPin";

/** 吸顶槽高度（上内边距 24 + 单行条 45），即吸顶线到滚动容器上沿的距离。 */
const SLOT_HEIGHT = 69;

interface Layout {
  roundTop: number;
  roundBottom: number;
  leadBottom: number;
}
const layout: Layout = { roundTop: 0, roundBottom: 0, leadBottom: 0 };

function rect(top: number, bottom: number): DOMRect {
  return {
    top,
    bottom,
    left: 0,
    right: 0,
    width: 0,
    height: bottom - top,
    x: 0,
    y: top,
  } as DOMRect;
}

const turn: RenderTurn = {
  turnId: "u1",
  role: "user",
  createdAt: 1,
  endedAt: 1,
  userText: EN_SUBAGENT_WAKE,
  systemOrigin: "subagent_results",
  parts: [],
  toolCalls: [],
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.hasAttribute("data-chat-scroll-root")) return rect(0, 600);
    if (this.hasAttribute("data-round-id")) return rect(layout.roundTop, layout.roundBottom);
    if (this.dataset.turnId) return rect(layout.leadBottom - 45, layout.leadBottom);
    return rect(0, 0);
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(SLOT_HEIGHT);
});

afterEach(() => vi.restoreAllMocks());

/** 吸顶测量走 rAF（测试环境里是 setTimeout 0）。 */
async function flushFrame() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function scrollTo(next: Layout) {
  Object.assign(layout, next);
  fireEvent.scroll(screen.getByTestId("scroller"));
  await flushFrame();
}

const STUCK: Layout = { roundTop: -300, roundBottom: 500, leadBottom: -20 };
const IN_PLACE: Layout = { roundTop: 100, roundBottom: 800, leadBottom: 160 };
const SCROLLED_AWAY: Layout = { roundTop: -900, roundBottom: 40, leadBottom: -820 };

async function renderPin(initial: Layout, pinTurn: RenderTurn = turn) {
  Object.assign(layout, initial);
  render(
    <>
      <div data-testid="scroller" data-chat-scroll-root="">
        <div data-round-id="u1">
          <SystemTurnPin turn={pinTurn} threadId="t1" />
          <div data-turn-id="u1">原位提示条</div>
          <div>回答</div>
        </div>
      </div>
      <button type="button" data-testid="outside">
        外面
      </button>
    </>,
  );
  await flushFrame();
}

const layer = () => screen.getByTestId("system-turn-pin-layer");
const bar = () => screen.getByTestId("system-turn-pin-bar");
const panel = () => screen.queryByTestId("system-turn-pin-panel");

function press(element: HTMLElement) {
  act(() => {
    fireEvent.pointerDown(element);
    fireEvent.click(element);
  });
}

describe("SystemTurnPin", () => {
  it("原位提示条还看得见时隐藏、不可交互，也不算吸顶件", async () => {
    await renderPin(IN_PLACE);
    expect(layer()).toHaveAttribute("aria-hidden", "true");
    expect(layer().hasAttribute("inert")).toBe(true);
    expect(layer().hasAttribute("data-chat-pinned-lead")).toBe(false);
  });

  it("原位提示条滚过吸顶线后显示一行「标签 · 来源 · 标题 +N」", async () => {
    await renderPin(STUCK);
    expect(layer()).toHaveAttribute("aria-hidden", "false");
    expect(layer().hasAttribute("data-chat-pinned-lead")).toBe(true);
    expect(bar()).toHaveTextContent("子代理结果");
    expect(screen.getByTestId("notice-compact-origin")).toHaveTextContent("Price check for A");
    expect(screen.getByTestId("notice-compact-title")).toHaveTextContent("Basic $9/mo");
    expect(screen.getByTestId("notice-compact-more")).toHaveTextContent("+1");
    expect(bar()).toHaveAttribute("aria-expanded", "false");
  });

  it("点条展开原文浮层，按条列出；再点一次收起", async () => {
    await renderPin(STUCK);
    press(bar());
    expect(bar()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByTestId("system-turn-pin-entry")).toHaveLength(2);
    expect(panel()).toHaveTextContent("Team $15");
    press(bar());
    expect(panel()).toBeNull();
  });

  it("按 Esc 或点浮层外面收起，点浮层里面不收", async () => {
    await renderPin(STUCK);
    press(bar());
    press(screen.getAllByTestId("system-turn-pin-entry")[0]);
    expect(panel()).not.toBeNull();
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(panel()).toBeNull();

    press(bar());
    press(screen.getByTestId("outside"));
    expect(panel()).toBeNull();
  });

  it("本轮滚走（离开吸顶）时自动收起，滚回来仍是收起态", async () => {
    await renderPin(STUCK);
    press(bar());
    expect(panel()).not.toBeNull();
    await scrollTo(SCROLLED_AWAY);
    expect(panel()).toBeNull();
    expect(layer()).toHaveAttribute("aria-hidden", "true");
    await scrollTo(STUCK);
    expect(layer()).toHaveAttribute("aria-hidden", "false");
    expect(panel()).toBeNull();
  });

  it("滚回原位（提示条重新露出）时淡出", async () => {
    await renderPin(STUCK);
    await scrollTo(IN_PLACE);
    expect(layer()).toHaveAttribute("aria-hidden", "true");
    expect(layer().style.opacity).toBe("0");
  });

  it("定时轮：精简条标题是定时项标题，原文浮层只有要做的事（与原位来源行一致）", async () => {
    const schedule: RenderTurn = {
      ...turn,
      userText: scheduledDisplayContent("日报", "汇总今天的提交", true),
      systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK,
    };
    await renderPin(STUCK, schedule);
    expect(screen.getByTestId("notice-compact-title")).toHaveTextContent("日报");
    expect(bar()).not.toHaveTextContent("⏰");
    press(bar());
    expect(screen.getAllByTestId("system-turn-pin-entry")).toHaveLength(1);
    expect(panel()).toHaveTextContent("汇总今天的提交");
    expect(panel()).not.toHaveTextContent("⏰");
  });
});

describe("SystemTurnPin 跟随原位提示条尺寸", () => {
  /** 记下每个 ResizeObserver 盯的元素，供用例模拟「只有这个元素变了尺寸」。 */
  const watchers: { callback: () => void; targets: Element[] }[] = [];
  const originalObserver = globalThis.ResizeObserver;
  beforeEach(() => {
    watchers.length = 0;
    globalThis.ResizeObserver = class {
      private readonly entry: { callback: () => void; targets: Element[] };
      constructor(callback: () => void) {
        this.entry = { callback, targets: [] };
        watchers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.push(target);
      }
      unobserve() {}
      disconnect() {
        this.entry.targets = [];
      }
    } as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    cleanup();
    globalThis.ResizeObserver = originalObserver;
  });

  async function resize(target: Element) {
    for (const w of watchers) if (w.targets.includes(target)) w.callback();
    await flushFrame();
  }

  it("最新一轮占满视口、来信卡片挂载后才长高：精简条撤回，不叠在卡片上", async () => {
    // 最新一轮略微滚过容器上沿，min-height 撑满；原位提示条刚挂载时还没内容，整条在容器上沿之上。
    await renderPin({ roundTop: -50, roundBottom: 600, leadBottom: -5 });
    expect(layer()).toHaveAttribute("aria-hidden", "false");
    // 卡片长成完整高度，轮次尺寸不变（min-height），也没有滚动。
    layout.leadBottom = 200;
    await resize(screen.getByText("原位提示条"));
    expect(layer()).toHaveAttribute("aria-hidden", "true");
    expect(layer().style.opacity).toBe("0");
  });
});

describe("SystemTurnPin 与轮中送达去重", () => {
  const WAKE_SEG = "seg-wake";
  /** 轮中送达段（seq 1）之后的唤醒轮用户段（seq 2）。 */
  function seedRedelivery(wakeText: string) {
    const user = { threadId: "t1", createdAt: 1, role: "user", segType: "user" } as const;
    useChatStore.setState({
      segmentsByThread: {
        t1: [
          {
            ...user,
            id: "seg-mid",
            turnId: "a0-steer-1",
            seqNo: 1,
            content: EN_QUESTION_WAKE,
            metadata: {
              systemOrigin: "subagent_results",
              midRoundDelivery: { delivery_id: "d1", worker_ids: ["w9"] },
            },
          },
          { ...user, id: WAKE_SEG, turnId: "u1", seqNo: 2, content: wakeText, metadata: {} },
        ],
      },
    });
  }
  const wakeTurn = (text: string): RenderTurn => ({
    ...turn,
    userText: text,
    userSegmentId: WAKE_SEG,
  });

  afterEach(() => {
    cleanup();
    useChatStore.setState({ segmentsByThread: {} });
  });

  it("只含重发提问的唤醒轮：原位不画，吸顶条也不画", async () => {
    seedRedelivery(EN_QUESTION_WAKE);
    await renderPin(STUCK, wakeTurn(EN_QUESTION_WAKE));
    expect(screen.queryByTestId("system-turn-pin")).toBeNull();
  });

  it("结论 + 重发提问：吸顶条只列结论", async () => {
    seedRedelivery(EN_COMBINED_WAKE);
    await renderPin(STUCK, wakeTurn(EN_COMBINED_WAKE));
    expect(screen.getByTestId("notice-compact-more")).toHaveTextContent("+1");
    press(bar());
    expect(screen.getAllByTestId("system-turn-pin-entry")).toHaveLength(2);
    expect(panel()).not.toHaveTextContent("Restyle panel");
  });
});
