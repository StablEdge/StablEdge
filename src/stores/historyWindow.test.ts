import { describe, it, expect } from "vitest";
import type { RenderTurn } from "../entities/chat/types";
import {
  takeRecentRounds,
  countUserRounds,
  RENDER_INITIAL_ROUNDS,
  groupTurnsIntoRounds,
  roundsNeededForSegment,
  splitLatestRound,
} from "./historyWindow";

function userTurn(id: string, text: string): RenderTurn {
  return {
    turnId: id,
    role: "user",
    createdAt: 0,
    endedAt: 0,
    userText: text,
    parts: [],
    toolCalls: [],
  };
}

function assistantTurn(id: string, text: string): RenderTurn {
  return {
    turnId: id,
    role: "assistant",
    createdAt: 0,
    endedAt: 0,
    finalText: text,
    parts: [],
    toolCalls: [],
  };
}

function buildRounds(n: number): RenderTurn[] {
  const turns: RenderTurn[] = [];
  for (let i = 0; i < n; i++) {
    turns.push(userTurn(`u${i}`, `q${i}`));
    turns.push(assistantTurn(`a${i}`, `r${i}`));
  }
  return turns;
}

describe("countUserRounds", () => {
  it("counts user turns", () => {
    expect(countUserRounds([])).toBe(0);
    expect(countUserRounds(buildRounds(3))).toBe(3);
  });
});

describe("takeRecentRounds", () => {
  it("returns all when fewer rounds than budget", () => {
    const turns = buildRounds(3);
    expect(takeRecentRounds(turns, RENDER_INITIAL_ROUNDS)).toHaveLength(6);
  });

  it("keeps only the most recent N rounds", () => {
    const turns = buildRounds(15);
    const windowed = takeRecentRounds(turns, 10);
    expect(countUserRounds(windowed)).toBe(10);
    expect(windowed[0].turnId).toBe("u5"); // 最近 10 轮从第 6 轮开始
    expect(windowed[windowed.length - 1].turnId).toBe("a14");
  });

  it("does NOT truncate a single long turn by chars", () => {
    const huge = "x".repeat(50_000);
    const turns = [userTurn("u0", huge), assistantTurn("a0", huge)];
    const windowed = takeRecentRounds(turns, 10);
    // 整轮完整保留，不因字符数被夹断。
    expect(windowed).toHaveLength(2);
    expect(windowed[0].userText).toHaveLength(50_000);
  });

  it("returns all for non-positive budget", () => {
    const turns = buildRounds(2);
    expect(takeRecentRounds(turns, 0)).toBe(turns);
  });
});

describe("render window round helpers", () => {
  it("groups turns by user rounds", () => {
    const turns = [
      assistantTurn("a0", "preface"),
      userTurn("u1", "q1"),
      assistantTurn("a1", "r1"),
      userTurn("u2", "q2"),
    ];
    expect(groupTurnsIntoRounds(turns).map((round) => round.turns.map((t) => t.turnId))).toEqual([
      ["a0"],
      ["u1", "a1"],
      ["u2"],
    ]);
  });

  it("calculates how many recent rounds are needed to reveal a segment", () => {
    const turns = [
      { ...userTurn("u0", "q0"), userSegmentId: "seg-u0" },
      {
        ...assistantTurn("a0", "r0"),
        parts: [{ type: "output" as const, content: "r0", seqNo: 1, segmentId: "seg-a0" }],
      },
      { ...userTurn("u1", "q1"), userSegmentId: "seg-u1" },
      assistantTurn("a1", "r1"),
      { ...userTurn("u2", "q2"), userSegmentId: "seg-u2" },
    ];
    expect(roundsNeededForSegment(turns, "seg-a0")).toBe(3);
    expect(roundsNeededForSegment(turns, "seg-u1")).toBe(2);
    expect(roundsNeededForSegment(turns, "missing")).toBeNull();
  });

  it("finds a plan card by its plan anchor", () => {
    const plan = { plan_id: "p1", title: "", summary: "", todos: [] };
    const turns = [
      userTurn("u0", "q0"),
      { ...assistantTurn("a0", "r0"), parts: [{ type: "plan" as const, seqNo: 1, plan }] },
      userTurn("u1", "q1"),
    ];
    expect(roundsNeededForSegment(turns, "plan:p1")).toBe(2);
    expect(roundsNeededForSegment(turns, "plan:p2")).toBeNull();
  });
});

describe("splitLatestRound", () => {
  it("returns empty head when there are no turns", () => {
    expect(splitLatestRound([])).toEqual({ head: [], userTurn: null, restTurns: [] });
  });

  it("keeps all turns in head when there is no user turn", () => {
    const turns = [assistantTurn("a0", "r0")];
    expect(splitLatestRound(turns)).toEqual({ head: turns, userTurn: null, restTurns: [] });
  });

  it("splits a single unfinished user round", () => {
    const turns = [userTurn("u0", "q0")];
    const split = splitLatestRound(turns);
    expect(split.head).toEqual([]);
    expect(split.userTurn?.turnId).toBe("u0");
    expect(split.restTurns).toEqual([]);
  });

  it("splits a completed single round", () => {
    const turns = [userTurn("u0", "q0"), assistantTurn("a0", "r0")];
    const split = splitLatestRound(turns);
    expect(split.head).toEqual([]);
    expect(split.userTurn?.turnId).toBe("u0");
    expect(split.restTurns.map((turn) => turn.turnId)).toEqual(["a0"]);
  });

  it("keeps older rounds in head and latest unfinished round sticky-ready", () => {
    const turns = [userTurn("u0", "q0"), assistantTurn("a0", "r0"), userTurn("u1", "q1")];
    const split = splitLatestRound(turns);
    expect(split.head.map((turn) => turn.turnId)).toEqual(["u0", "a0"]);
    expect(split.userTurn?.turnId).toBe("u1");
    expect(split.restTurns).toEqual([]);
  });
});
