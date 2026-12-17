import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/segmentTypes";
import {
  aggregateIslandStatus,
  deriveIslandStatus,
  hasPendingUserAction,
  isIslandAlertStatus,
  threadIslandStatus,
} from "./islandStatus";

function seg(segType: ChatSegment["segType"], metadata: Record<string, unknown>): ChatSegment {
  return {
    id: "s",
    threadId: "t",
    turnId: "u",
    seqNo: 1,
    createdAt: 0,
    role: "assistant",
    segType,
    content: "",
    metadata,
  } as ChatSegment;
}

describe("islandStatus", () => {
  it("detects pending approval and unanswered question", () => {
    expect(hasPendingUserAction([seg("tool_permission", { status: "pending" })])).toBe(true);
    expect(hasPendingUserAction([seg("tool_permission", { status: "approved" })])).toBe(false);
    expect(hasPendingUserAction([seg("ask_question", { questionId: "q" })])).toBe(true);
    expect(hasPendingUserAction([seg("ask_question", { answer: "yes" })])).toBe(false);
    expect(hasPendingUserAction([seg("ask_question", { answerExpired: true })])).toBe(false);
    expect(hasPendingUserAction([seg("assistant_final", {})])).toBe(false);
  });

  it("prioritises attention > streaming > unread > idle", () => {
    const pending = [seg("tool_permission", { status: "pending" })];
    expect(deriveIslandStatus({ streaming: true, unread: false, segments: pending })).toBe(
      "attention",
    );
    // 历史里遗留的待审批卡片在没有流式时不算"等待用户"。
    expect(deriveIslandStatus({ streaming: false, unread: false, segments: pending })).toBe("idle");
    expect(deriveIslandStatus({ streaming: true, unread: true, segments: [] })).toBe("streaming");
    expect(deriveIslandStatus({ streaming: false, unread: true, segments: [] })).toBe("unread");
    expect(deriveIslandStatus({ streaming: false, unread: false, segments: [] })).toBe("idle");
  });

  it("aggregates every island thread for the orb ring with the same priority", () => {
    expect(aggregateIslandStatus([])).toBe("idle");
    expect(aggregateIslandStatus(["idle", "unread"])).toBe("unread");
    expect(aggregateIslandStatus(["unread", "streaming", "idle"])).toBe("streaming");
    expect(aggregateIslandStatus(["streaming", "attention", "unread"])).toBe("attention");

    const source = {
      streamingByThread: { live: {}, ask: {} },
      completedUnreadThreadIds: ["done"],
      segmentsByThread: { ask: [seg("ask_question", { questionId: "q" })] },
    };
    expect(threadIslandStatus(source, "live")).toBe("streaming");
    expect(threadIslandStatus(source, "ask")).toBe("attention");
    expect(threadIslandStatus(source, "done")).toBe("unread");
    expect(threadIslandStatus(source, "quiet")).toBe("idle");
    const all = ["quiet", "done", "live", "ask"].map((id) => threadIslandStatus(source, id));
    expect(aggregateIslandStatus(all)).toBe("attention");
  });

  it("only attention and unread light the background alert dot", () => {
    expect(isIslandAlertStatus("attention")).toBe(true);
    expect(isIslandAlertStatus("unread")).toBe(true);
    expect(isIslandAlertStatus("streaming")).toBe(false);
    expect(isIslandAlertStatus("idle")).toBe(false);
  });
});
