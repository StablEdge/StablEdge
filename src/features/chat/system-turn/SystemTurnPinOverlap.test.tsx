/**
 * 系统轮吸顶精简条不叠在原位提示条上：单行原位提示条（高 45）比吸顶槽（上内边距 24 + 单行条 45）矮，
 * 本轮顶在容器上沿（新一轮发出后的默认位置）时整条落在吸顶槽范围里。各种系统轮都只在原位条
 * 整条滚出容器上沿后才显示精简条。jsdom 不排版，按元素标记假装各自的位置。
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import type { RenderTurn } from "../../../entities/chat/types";
import { EN_SUBAGENT_WAKE } from "../../background-subagents/wakeTextTestFixtures";
import { scheduledDisplayContent } from "../../thread-schedule/scheduledTurnText";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "./constants";
import { SystemTurnPin } from "./SystemTurnPin";

const SLOT_HEIGHT = 69;
const LEAD_HEIGHT = 45;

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

const base: RenderTurn = {
  turnId: "u1",
  role: "user",
  createdAt: 1,
  endedAt: 1,
  userText: EN_SUBAGENT_WAKE,
  systemOrigin: "subagent_results",
  parts: [],
  toolCalls: [],
};

const SYSTEM_TURN_KINDS: { name: string; turn: RenderTurn }[] = [
  { name: "子代理结果", turn: base },
  {
    name: "定时",
    turn: {
      ...base,
      userText: scheduledDisplayContent("日报", "汇总今天的提交", false),
      systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK,
    },
  },
  { name: "来信", turn: { ...base, userText: "来信正文", systemOrigin: "peer_message" } },
  { name: "插件恢复", turn: { ...base, userText: "继续", systemOrigin: "plugin_resume" } },
  { name: "提问已回答", turn: { ...base, userText: "Q-3：选 A", systemOrigin: "question_answer" } },
  { name: "其它系统轮", turn: { ...base, userText: "后台任务回报", systemOrigin: "other" } },
];

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.hasAttribute("data-chat-scroll-root")) return rect(0, 600);
    if (this.hasAttribute("data-round-id")) return rect(layout.roundTop, layout.roundBottom);
    if (this.dataset.turnId) return rect(layout.leadBottom - LEAD_HEIGHT, layout.leadBottom);
    return rect(0, 0);
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(SLOT_HEIGHT);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 吸顶测量走 rAF（测试环境里是 setTimeout 0）。 */
async function moveTo(next: Layout) {
  Object.assign(layout, next);
  fireEvent.scroll(screen.getByTestId("scroller"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const layer = () => screen.getByTestId("system-turn-pin-layer");

describe("SystemTurnPin 不叠在原位提示条上", () => {
  for (const kind of SYSTEM_TURN_KINDS) {
    it(`${kind.name}：原位条还露着（哪怕比吸顶槽矮）不显示，整条滚出容器上沿才显示`, async () => {
      Object.assign(layout, { roundTop: 0, roundBottom: 600, leadBottom: LEAD_HEIGHT });
      render(
        <div data-testid="scroller" data-chat-scroll-root="">
          <div data-round-id="u1">
            <SystemTurnPin turn={kind.turn} threadId="t1" />
            <div data-turn-id="u1">原位提示条</div>
          </div>
        </div>,
      );
      // 本轮顶在容器上沿，单行原位条整条在吸顶槽范围里。
      await moveTo({ ...layout });
      expect(layer()).toHaveAttribute("aria-hidden", "true");
      // 滚了一半：原位条上半截已出容器，下半截还露在吸顶槽底下。
      await moveTo({ roundTop: -30, roundBottom: 570, leadBottom: 15 });
      expect(layer()).toHaveAttribute("aria-hidden", "true");
      // 整条滚出容器上沿。
      await moveTo({ roundTop: -50, roundBottom: 550, leadBottom: -5 });
      expect(layer()).toHaveAttribute("aria-hidden", "false");
    });
  }
});
