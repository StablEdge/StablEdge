import { describe, expect, it } from "vitest";
import type { RenderTurn } from "../../../entities/chat/types";
import { groupTurnsIntoRounds } from "../../../stores/historyWindow";
import { PIN_BACKDROP_CLASS } from "../system-turn/constants";
import { CHAT_LEAD_INSET_CLASS, CHAT_STACK_GAP_CLASS } from "./chatSpacing";
import {
  isRoundLeadPinned,
  ROUND_LEAD_KIND,
  roundBlockClassName,
  roundLeadKind,
  type RoundLeadKind,
} from "./roundPin";

function turn(turnId: string, role: "user" | "assistant"): RenderTurn {
  const userText = role === "user" ? `问题 ${turnId}` : undefined;
  return { turnId, role, userText, createdAt: 0, endedAt: 0, parts: [], toolCalls: [] };
}

describe("isRoundLeadPinned", () => {
  it("以用户气泡开头的最新轮按最新轮开关吸顶", () => {
    const [round] = groupTurnsIntoRounds([turn("u1", "user"), turn("a1", "assistant")]);
    expect(isRoundLeadPinned(round, "u1", true, false)).toBe(true);
    expect(isRoundLeadPinned(round, "u1", false, true)).toBe(false);
  });

  it("非最新轮按历史轮开关吸顶", () => {
    const [round] = groupTurnsIntoRounds([turn("u1", "user"), turn("a1", "assistant")]);
    expect(isRoundLeadPinned(round, "u2", false, true)).toBe(true);
  });

  it("分页裁掉用户轮、首轮以助手轮开头时（complex 续跑）从不吸顶", () => {
    // 原轮几百段，尾页只装得下原轮尾部与无用户消息的续跑轮。
    const [round] = groupTurnsIntoRounds([
      turn("a-original", "assistant"),
      turn("a-resume", "assistant"),
    ]);
    expect(isRoundLeadPinned(round, null, true, true)).toBe(false);
    expect(isRoundLeadPinned(round, round.id, true, true)).toBe(false);
  });

  it("系统轮（来信 / 后台送达 / 定时 / 问题已回答 / 空正文）与用户轮一样按开关吸顶，画精简条", () => {
    const peer = { ...turn("u1", "user"), userText: "来信正文", systemOrigin: "peer_message" };
    const empty = { ...turn("u2", "user"), userText: "" };
    const schedule = { ...turn("u4", "user"), userText: "早报", systemOrigin: "scheduled_task" };
    const answered = {
      ...turn("u5", "user"),
      userText: "Q-3：答",
      systemOrigin: "question_answer",
    };
    for (const lead of [peer, empty, schedule, answered]) {
      const [round] = groupTurnsIntoRounds([lead, turn("a1", "assistant")]);
      expect(roundLeadKind(round)).toBe(ROUND_LEAD_KIND.SYSTEM);
      expect(isRoundLeadPinned(round, round.id, true, false)).toBe(true);
      expect(isRoundLeadPinned(round, round.id, false, true)).toBe(false);
      expect(isRoundLeadPinned(round, "other", false, true)).toBe(true);
    }
    const [normal] = groupTurnsIntoRounds([
      { ...turn("u3", "user"), userText: "普通问题" },
      turn("a3", "assistant"),
    ]);
    expect(roundLeadKind(normal)).toBe(ROUND_LEAD_KIND.BUBBLE);
    expect(isRoundLeadPinned(normal, normal.id, true, true)).toBe(true);
  });

  it("系统轮的吸顶也受两个开关管：都关时不吸顶", () => {
    const peer = { ...turn("u1", "user"), userText: "来信", systemOrigin: "peer_message" };
    const [round] = groupTurnsIntoRounds([peer, turn("a1", "assistant")]);
    expect(isRoundLeadPinned(round, round.id, false, false)).toBe(false);
    expect(isRoundLeadPinned(round, null, false, false)).toBe(false);
  });
});

describe("占位条（起点在更早的记录里）", () => {
  const resumeRound = () =>
    groupTurnsIntoRounds([turn("a-original", "assistant"), turn("a-resume", "assistant")])[0];

  it("首轮以助手轮开头且更早还有记录时画占位条，并按开关吸顶", () => {
    const round = resumeRound();
    expect(roundLeadKind(round, true)).toBe(ROUND_LEAD_KIND.PLACEHOLDER);
    expect(isRoundLeadPinned(round, null, false, true, true)).toBe(true);
    expect(isRoundLeadPinned(round, round.id, true, false, true)).toBe(true);
    expect(isRoundLeadPinned(round, round.id, false, true, true)).toBe(false);
  });

  it("不具备条件时以助手轮开头的轮次仍不吸顶、不画占位条", () => {
    const round = resumeRound();
    expect(roundLeadKind(round)).toBe(ROUND_LEAD_KIND.NONE);
    expect(roundLeadKind(round, false)).toBe(ROUND_LEAD_KIND.NONE);
    expect(isRoundLeadPinned(round, null, true, true, false)).toBe(false);
  });

  it("以用户或系统轮开头的轮次即使是首轮也不画占位条", () => {
    const [bubble] = groupTurnsIntoRounds([turn("u1", "user"), turn("a1", "assistant")]);
    const [system] = groupTurnsIntoRounds([
      { ...turn("u2", "user"), systemOrigin: "subagent_results" },
      turn("a2", "assistant"),
    ]);
    expect(roundLeadKind(bubble, true)).toBe(ROUND_LEAD_KIND.BUBBLE);
    expect(roundLeadKind(system, true)).toBe(ROUND_LEAD_KIND.SYSTEM);
  });
});

describe("roundBlockClassName（轮首留白只挂一处）", () => {
  const classes = (pinned: boolean, kind: RoundLeadKind) =>
    roundBlockClassName(pinned, kind).split(/\s+/);

  it("气泡 / 占位条整块吸顶时留白在吸顶底衬里，轮次外层不再重复", () => {
    expect(PIN_BACKDROP_CLASS.split(/\s+/)).toContain(CHAT_LEAD_INSET_CLASS);
    for (const kind of [ROUND_LEAD_KIND.BUBBLE, ROUND_LEAD_KIND.PLACEHOLDER]) {
      expect(classes(true, kind)).toEqual([CHAT_STACK_GAP_CLASS]);
    }
  });

  it("系统轮、不吸顶的气泡和助手轮开头的轮次把留白挂在轮次外层，与上一轮距离一致", () => {
    const cases: Array<[boolean, RoundLeadKind]> = [
      [true, ROUND_LEAD_KIND.SYSTEM],
      [false, ROUND_LEAD_KIND.SYSTEM],
      [false, ROUND_LEAD_KIND.BUBBLE],
      [false, ROUND_LEAD_KIND.PLACEHOLDER],
      [false, ROUND_LEAD_KIND.NONE],
    ];
    for (const [pinned, kind] of cases) {
      expect(classes(pinned, kind)).toEqual([CHAT_STACK_GAP_CLASS, CHAT_LEAD_INSET_CLASS]);
    }
  });
});
