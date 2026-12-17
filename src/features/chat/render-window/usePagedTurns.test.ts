import { describe, expect, it } from "vitest";
import type { RenderTurn } from "../../../stores/chatStore";
import { trimLeadingPartialRound } from "./usePagedTurns";

function turn(id: string, role: "user" | "assistant", segmentId = `${id}-seg`): RenderTurn {
  return {
    turnId: id,
    role,
    createdAt: 0,
    endedAt: 0,
    toolCalls: [],
    userSegmentId: role === "user" ? segmentId : undefined,
    parts: [{ type: "output", content: id, seqNo: 0, segmentId }],
  } as RenderTurn;
}

describe("trimLeadingPartialRound", () => {
  const turns = [
    turn("a1", "assistant"),
    turn("a2", "assistant"),
    turn("u1", "user"),
    turn("a3", "assistant"),
  ];

  it("drops the head half-round while earlier history is still unloaded", () => {
    expect(trimLeadingPartialRound(turns, true).map((t) => t.turnId)).toEqual(["u1", "a3"]);
  });

  it("keeps everything once the page reaches the beginning of the thread", () => {
    expect(trimLeadingPartialRound(turns, false)).toBe(turns);
  });

  it("does not trim when the page has no user turn or the head already starts with one", () => {
    const noUser = [turn("a1", "assistant"), turn("a2", "assistant")];
    expect(trimLeadingPartialRound(noUser, true)).toBe(noUser);
    const startsWithUser = [turn("u1", "user"), turn("a1", "assistant")];
    expect(trimLeadingPartialRound(startsWithUser, true)).toBe(startsWithUser);
  });

  it("keeps the half-round when it contains the search reveal target", () => {
    expect(trimLeadingPartialRound(turns, true, "a2-seg")).toBe(turns);
  });

  it("keeps the half-round when it holds the plan card a notification points at", () => {
    const planTurn = {
      ...turn("a2", "assistant"),
      parts: [
        { type: "plan", seqNo: 0, plan: { plan_id: "p1", title: "", summary: "", todos: [] } },
      ],
    } as RenderTurn;
    const withPlan = [turn("a1", "assistant"), planTurn, turn("u1", "user")];
    expect(trimLeadingPartialRound(withPlan, true, "plan:p1")).toBe(withPlan);
  });
});
