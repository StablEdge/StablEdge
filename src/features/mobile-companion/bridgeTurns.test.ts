import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { SUBAGENT_WAKE_MARKER } from "../background-subagents/subagentWakeText";

vi.mock("./bridgeView", () => ({
  isBusy: () => false,
  findThread: () => undefined,
  segmentsOf: () => [],
}));
vi.mock("../../stores/chatStore", () => ({ useChatStore: { getState: () => ({}) } }));

import { resetThinkingForTest, setViewing } from "./bridgeThinking";
import {
  LEGACY_WINDOW_TURNS,
  OUTLINE_TITLE_CHARS,
  closePaged,
  isPagedView,
  lastTurnOf,
  legacyViewers,
  markOpened,
  outlineItemOf,
  recentTurnsWindow,
  resetTurnsForTest,
  turnFrames,
  turnStarts,
} from "./bridgeTurns";

const seg = (
  id: string,
  turnId: string,
  seqNo: number,
  role: string,
  segType: string,
  content = "",
  metadata?: Record<string, unknown>,
) =>
  ({
    id,
    threadId: "t1",
    turnId,
    seqNo,
    createdAt: seqNo * 10,
    role,
    segType,
    content,
    ...(metadata ? { metadata } : {}),
  }) as ChatSegment;
const ask = (n: number, content = `q${n}`, metadata?: Record<string, unknown>) =>
  seg(`u${n}`, `r${n}`, n * 10, "user", "user", content, metadata);
const reply = (n: number, metadata?: Record<string, unknown>) =>
  seg(`a${n}`, `r${n}`, n * 10 + 1, "assistant", "assistant_final", `a${n}`, metadata);
const rounds = (count: number) =>
  Array.from({ length: count }, (_, i) => [ask(i + 1), reply(i + 1)]).flat();

const LETTER = {
  id: "m1",
  chain_id: "c1",
  from_thread_id: "t-ub",
  from_title: "UB",
  from_workspace_uuid: null,
  to_thread_id: "t1",
  in_reply_to: null,
  hop: 1,
  body: "部署完成",
  created_at_ms: 42,
};
const WAKE = `${SUBAGENT_WAKE_MARKER}以下是结论：\n\n### operator「改样式」· 完成 · 用时 0:30\nworker_id: w-1\n\n改好了\n\n请结合这些结论继续：…`;
const online = new Set(["p1", "p2"]);

beforeEach(() => {
  resetThinkingForTest();
  resetTurnsForTest();
});

describe("轮的切分", () => {
  it("同一 turnId 连着的用户段算一轮，第一个用户段之前的段不算起点", () => {
    const segments = [
      seg("s0", "r0", 1, "assistant", "assistant_final", "fork"),
      ask(1),
      seg("u1b", "r1", 11, "user", "attachment"),
      reply(1),
      ask(2),
    ];
    expect(turnStarts(segments)).toEqual([1, 4]);
  });
});

describe("旧手机兜底窗口", () => {
  it(`超过 ${LEGACY_WINDOW_TURNS} 轮只留最近几轮，并标 more`, () => {
    const { messages, more } = recentTurnsWindow(rounds(LEGACY_WINDOW_TURNS + 2));
    expect(messages[0].id).toBe("u3");
    expect(messages[messages.length - 1].id).toBe(`a${LEGACY_WINDOW_TURNS + 2}`);
    expect(more).toBe(true);
  });

  it("不超过时整段都在，more 为 false", () => {
    const { messages, more } = recentTurnsWindow(rounds(LEGACY_WINDOW_TURNS));
    expect(messages).toHaveLength(LEGACY_WINDOW_TURNS * 2);
    expect(more).toBe(false);
    expect(recentTurnsWindow(undefined)).toEqual({ messages: [], more: false });
  });
});

describe("最后一轮", () => {
  it("取最后一个用户段到末尾，id / seq / at 用用户段的", () => {
    const last = lastTurnOf(rounds(3), true);
    expect(last?.turn).toMatchObject({ id: "r3", seq: 30, at: 300, running: true });
    expect(last?.turn.messages.map((m) => m.id)).toEqual(["u3", "a3"]);
    expect(last?.turn.truncated).toBeUndefined();
    expect(lastTurnOf(rounds(1), false)?.turn).not.toHaveProperty("running");
    expect(lastTurnOf([], false)).toBeNull();
  });

  it("没有用户段时整段算第 0 轮，来源 system、标题为空", () => {
    const only = [seg("s0", "r0", 3, "assistant", "assistant_final", "导入的")];
    expect(lastTurnOf(only, false)?.outline).toEqual({
      id: "r0",
      seq: 3,
      at: 30,
      title: "",
      source: "system",
    });
  });

  it("回复太多时轮内裁剪并标 truncated", () => {
    const long = [ask(1), ...Array.from({ length: 60 }, (_, i) => ({ ...reply(1), id: `a${i}` }))];
    expect(lastTurnOf(long, false)?.turn.truncated).toBe(true);
  });
});

describe("目录条目", () => {
  it("标题去掉内联标记、压空白，带图片附件和第一条回复的模型", () => {
    const head = ask(1, "<file:f1|pic.png|/x/pic.png> 看看   这张\n图");
    const item = outlineItemOf([
      head,
      reply(1, { modelKey: "auto" }),
      reply(1, { modelKey: "m-1" }),
    ]);
    expect(item).toEqual({
      id: "r1",
      seq: 10,
      at: 100,
      title: "看看 这张 图",
      source: "user",
      attachment: "image",
      model_key: "m-1",
    });
  });

  it(`标题最多 ${OUTLINE_TITLE_CHARS} 字`, () => {
    const item = outlineItemOf([ask(1, "字".repeat(OUTLINE_TITLE_CHARS + 30))]);
    expect([...(item?.title ?? "")]).toHaveLength(OUTLINE_TITLE_CHARS);
  });

  it("来信、子代理结论、其他系统轮各标来源", () => {
    const letter = ask(1, "【消息互通·UI】收到", { peerMessages: [LETTER] });
    expect(outlineItemOf([letter])).toMatchObject({
      source: "peer",
      source_name: "UB",
      title: "收到",
    });
    expect(outlineItemOf([ask(2, WAKE)])).toMatchObject({
      source: "subagent",
      source_name: "operator · 改样式",
      title: "改好了",
    });
    const timed = outlineItemOf([ask(3, "到点了", { systemOrigin: "scheduled_task" })]);
    expect(timed).toMatchObject({ source: "system", title: "到点了" });
    expect(timed).not.toHaveProperty("source_name");
  });
});

describe("分页设备的 conversation.turn", () => {
  it("新一轮的第一帧带目录条目，之后同一轮不再带；旧手机不收", () => {
    setViewing("p1", "t1");
    setViewing("p2", "t1");
    markOpened("p1", "t1", true, rounds(1), 0);
    expect(isPagedView("p1", "t1")).toBe(true);
    expect(legacyViewers("t1", online)).toEqual(["p2"]);

    expect(turnFrames("t1", rounds(1), false, online)[0].body).not.toHaveProperty("outline_item");
    const [first, ...rest] = turnFrames("t1", rounds(2), true, online);
    expect(rest).toEqual([]);
    expect(first.deviceId).toBe("p1");
    expect(first.body.conversation_id).toBe("t1");
    expect(first.body.turn).toMatchObject({ id: "r2", running: true });
    expect(first.body.outline_item).toMatchObject({ id: "r2", seq: 20, title: "q2" });
    expect(turnFrames("t1", rounds(2), false, online)[0].body).not.toHaveProperty("outline_item");
  });

  it("打开时段还没载入：打开前就有的轮不算新一轮，打开后开始的才带目录条目", () => {
    setViewing("p1", "t1");
    markOpened("p1", "t1", true, undefined, 250);
    expect(turnFrames("t1", rounds(2), false, online)[0].body).not.toHaveProperty("outline_item");
    expect(turnFrames("t1", rounds(3), true, online)[0].body.outline_item?.id).toBe("r3");
  });

  it("关掉、改成非分页打开或换了对话后不再收", () => {
    setViewing("p1", "t1");
    markOpened("p1", "t1", true, rounds(1), 0);
    closePaged("p1", "other");
    expect(turnFrames("t1", rounds(2), false, online)).toHaveLength(1);
    closePaged("p1", "t1");
    expect(turnFrames("t1", rounds(2), false, online)).toEqual([]);
    markOpened("p1", "t1", true, rounds(1), 0);
    markOpened("p1", "t1", false, rounds(1), 0);
    expect(turnFrames("t1", rounds(2), false, online)).toEqual([]);
    markOpened("p1", "t1", true, rounds(1), 0);
    setViewing("p1", "t2");
    expect(turnFrames("t1", rounds(2), false, online)).toEqual([]);
    expect(turnFrames("t1", rounds(2), false, new Set())).toEqual([]);
  });
});
