import { describe, expect, it } from "vitest";
import type { ChatSegment } from "./types";
import {
  partIsPlanAnchor,
  planAnchorId,
  planIdFromAnchor,
  segmentMatchesAnchor,
} from "./planAnchor";

function seg(id: string, segType: ChatSegment["segType"], planId?: string): ChatSegment {
  return {
    id,
    threadId: "t",
    turnId: "turn",
    seqNo: 1,
    createdAt: 0,
    role: "assistant",
    segType,
    content: "",
    ...(planId ? { metadata: { plan: { plan_id: planId } } } : {}),
  };
}

describe("planAnchor", () => {
  it("round-trips a plan id through the anchor and rejects plain segment ids", () => {
    expect(planAnchorId("p1")).toBe("plan:p1");
    expect(planIdFromAnchor("plan:p1")).toBe("p1");
    expect(planIdFromAnchor("seg-1")).toBeNull();
    expect(planIdFromAnchor("plan:")).toBeNull();
  });

  it("matches the plan render part with the same plan id only", () => {
    const part = { type: "plan", plan: { plan_id: "p1" } };
    expect(partIsPlanAnchor(part, "plan:p1")).toBe(true);
    expect(partIsPlanAnchor(part, "plan:p2")).toBe(false);
    expect(partIsPlanAnchor({ type: "output" }, "plan:p1")).toBe(false);
    expect(partIsPlanAnchor(part, "p1")).toBe(false);
  });

  it("matches a segment by id, or a plan segment by its plan id", () => {
    expect(segmentMatchesAnchor(seg("seg-1", "assistant_final"), "seg-1")).toBe(true);
    expect(segmentMatchesAnchor(seg("seg-2", "plan", "p1"), "plan:p1")).toBe(true);
    expect(segmentMatchesAnchor(seg("seg-2", "plan", "p1"), "plan:p9")).toBe(false);
    expect(segmentMatchesAnchor(seg("seg-3", "assistant_final"), "plan:p1")).toBe(false);
  });
});
