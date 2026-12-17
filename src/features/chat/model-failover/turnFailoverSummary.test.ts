import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import {
  EMPTY_TURN_FAILOVER_SUMMARY,
  markLastFailoverFailed,
  summarizeTurnFailover,
} from "./turnFailoverSummary";

const TURN = "turn-a";

function failover(
  seqNo: number,
  fromModel: string,
  toModel: string,
  reason: string,
  turnId: string = TURN,
): ChatSegment {
  return {
    id: `seg-${seqNo}`,
    threadId: "thread-1",
    turnId,
    seqNo,
    createdAt: seqNo,
    role: "assistant",
    segType: "model_failover",
    content: "",
    metadata: { fromModel, toModel, reason, source: "agent" },
  };
}

const answer: ChatSegment = {
  ...failover(9, "", "", ""),
  id: "seg-final",
  segType: "assistant_final",
  content: "正文",
  metadata: { modelKey: "a" },
};

describe("summarizeTurnFailover", () => {
  it("returns the empty summary when the turn never switched", () => {
    expect(summarizeTurnFailover([answer], TURN)).toBe(EMPTY_TURN_FAILOVER_SUMMARY);
  });

  it("lists the tried models in order and the last one as the responding model", () => {
    const segs = [
      failover(1, "a", "b", "model_unavailable"),
      failover(2, "b", "c", "quota_exhausted"),
      answer,
    ];
    expect(summarizeTurnFailover(segs, TURN)).toEqual({
      respondedModel: "c",
      triedModels: ["a", "b", "c"],
      hadModelUnavailable: true,
    });
  });

  it("ignores other turns but includes the steer continuation runs of this turn", () => {
    const segs = [
      failover(1, "x", "y", "model_unavailable", "turn-other"),
      failover(2, "a", "b", "rate_limited", `${TURN}-run-1`),
    ];
    expect(summarizeTurnFailover(segs, TURN)).toEqual({
      respondedModel: "b",
      triedModels: ["a", "b"],
      hadModelUnavailable: false,
    });
  });

  it("does not count a switch back to the primary model", () => {
    const segs = [failover(1, "a", "b", "rate_limited"), failover(2, "b", "a", "primary_restored")];
    expect(summarizeTurnFailover(segs, TURN)).toMatchObject({
      respondedModel: "b",
      triedModels: ["a", "b"],
    });
  });
});

describe("markLastFailoverFailed", () => {
  it("marks only the last switch of the turn", () => {
    const segs = [failover(1, "a", "b", "rate_limited"), failover(2, "b", "c", "rate_limited")];
    const next = markLastFailoverFailed(segs, TURN);
    expect(next[0]).toBe(segs[0]);
    expect(next[1].metadata).toMatchObject({ failoverFailed: true, toModel: "c" });
  });

  it("returns the same array when the target does not match or nothing is left to mark", () => {
    const segs = [failover(1, "a", "b", "rate_limited")];
    expect(markLastFailoverFailed(segs, TURN, "z")).toBe(segs);
    expect(markLastFailoverFailed([answer], TURN)).toEqual([answer]);
    const marked = markLastFailoverFailed(segs, TURN, "b");
    expect(markLastFailoverFailed(marked, TURN)).toBe(marked);
  });

  it("never marks a switch back to the primary model", () => {
    const segs = [failover(1, "b", "a", "primary_restored")];
    expect(markLastFailoverFailed(segs, TURN)).toBe(segs);
  });
});
