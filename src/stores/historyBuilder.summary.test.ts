import { describe, it, expect } from "vitest";
import { buildHistoryFromSegments } from "./historyBuilder";
import type { ChatSegment } from "../entities/chat/types";

function seg(overrides: Partial<ChatSegment>): ChatSegment {
  return {
    id: "s1",
    threadId: "t1",
    turnId: "turn1",
    seqNo: 0,
    createdAt: 1000,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    ...overrides,
  };
}

describe("buildHistoryFromSegments", () => {
  it("returns empty for no segments", () => {
    expect(buildHistoryFromSegments([])).toEqual([]);
  });

  it("builds user + assistant history", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "u1",
        turnId: "turn-u",
        role: "user",
        segType: "user",
        content: "question",
        seqNo: 1,
        createdAt: 1000,
      }),
      seg({
        id: "a1",
        turnId: "turn-a",
        role: "assistant",
        segType: "assistant_final",
        content: "answer",
        seqNo: 2,
        createdAt: 2000,
      }),
    ];
    const history = buildHistoryFromSegments(segments);
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ type: "human", content: "question" });
    expect(history[1]).toMatchObject({ type: "ai", content: "answer" });
  });

  it("rebuilds persisted user images in their original order", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "u1",
        turnId: "turn-u",
        role: "user",
        segType: "user",
        content: "compare",
        seqNo: 1,
        metadata: {
          imageAttachments: [
            { path: "D:/in/first.png", name: "first.png", mime_type: "image/png" },
            { path: "D:/in/second.png", name: "second.png", mime_type: "image/png" },
          ],
        },
      }),
    ];

    expect(buildHistoryFromSegments(segments)).toEqual([
      {
        type: "human",
        role: "user",
        content: "compare",
        image_attachments: [
          { path: "D:/in/first.png", name: "first.png", mime_type: "image/png" },
          { path: "D:/in/second.png", name: "second.png", mime_type: "image/png" },
        ],
        anchor_seq: 1,
      },
    ]);
  });

  it("appends harness summary as a compact ai entry", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "u1",
        turnId: "turn-u",
        role: "user",
        segType: "user",
        content: "做报表",
        seqNo: 1,
        createdAt: 1000,
      }),
      seg({
        id: "a1",
        turnId: "turn-a",
        role: "assistant",
        segType: "assistant_final",
        content: "最后一个 todo 完成说明",
        seqNo: 2,
        createdAt: 2000,
      }),
      seg({
        id: "hs1",
        turnId: "turn-a",
        role: "assistant",
        segType: "harness_summary",
        content: "全部完成，产物 output.xlsx",
        seqNo: 3,
        createdAt: 3000,
      }),
    ];
    const history = buildHistoryFromSegments(segments);
    expect(history).toHaveLength(3);
    expect(history[2].type).toBe("ai");
    expect(history[2].content).toContain("任务收尾总结");
    expect(history[2].content).toContain("全部完成，产物 output.xlsx");
  });

  it("cuts history at the latest summary segment", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "u1",
        turnId: "turn-u",
        role: "user",
        segType: "user",
        content: "old question",
        seqNo: 1,
        createdAt: 1000,
      }),
      seg({
        id: "a1",
        turnId: "turn-a",
        segType: "assistant_final",
        content: "old answer",
        seqNo: 2,
        createdAt: 2000,
      }),
      seg({
        id: "sum1",
        turnId: "turn-b",
        segType: "summary",
        content: "Handoff State: everything so far",
        seqNo: 3,
        createdAt: 3000,
        metadata: { tokensBefore: 190_000, tokensAfter: 4_000, attachmentsText: "" },
      }),
      seg({
        id: "a2",
        turnId: "turn-b",
        segType: "assistant_final",
        content: "post-compact answer",
        seqNo: 4,
        createdAt: 4000,
      }),
    ];
    const history = buildHistoryFromSegments(segments);
    expect(history).toHaveLength(2);
    expect(history[0].type).toBe("human");
    expect(history[0].content).toContain("This conversation was compacted");
    expect(history[0].content).toContain("Handoff State: everything so far");
    expect(history[1]).toMatchObject({ type: "ai", content: "post-compact answer" });
    expect(history.some((h) => h.content.includes("old question"))).toBe(false);
    expect(history.some((h) => h.content === "old answer")).toBe(false);
  });

  it("emits attachments as a second human entry after the summary", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "sum1",
        turnId: "turn-b",
        segType: "summary",
        content: "summary body",
        seqNo: 1,
        createdAt: 1000,
        metadata: { attachmentsText: "<system-reminder>skills</system-reminder>" },
      }),
    ];
    const history = buildHistoryFromSegments(segments);
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      type: "human",
      content: "<system-reminder>skills</system-reminder>",
    });
  });

  it("uses only the latest summary when multiple exist", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "sum1",
        turnId: "turn-a",
        segType: "summary",
        content: "first summary",
        seqNo: 1,
        createdAt: 1000,
      }),
      seg({
        id: "a1",
        turnId: "turn-a",
        segType: "assistant_final",
        content: "mid answer",
        seqNo: 2,
        createdAt: 2000,
      }),
      seg({
        id: "sum2",
        turnId: "turn-b",
        segType: "summary",
        content: "second summary",
        seqNo: 3,
        createdAt: 3000,
      }),
      seg({
        id: "a2",
        turnId: "turn-b",
        segType: "assistant_final",
        content: "final answer",
        seqNo: 4,
        createdAt: 4000,
      }),
    ];
    const history = buildHistoryFromSegments(segments);
    expect(history[0].content).toContain("second summary");
    expect(history.some((h) => h.content.includes("first summary"))).toBe(false);
    expect(history.some((h) => h.content.includes("mid answer"))).toBe(false);
    expect(history[history.length - 1].content).toBe("final answer");
  });

  it("ignores empty summary segments", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "u1",
        turnId: "turn-u",
        role: "user",
        segType: "user",
        content: "question",
        seqNo: 1,
        createdAt: 1000,
      }),
      seg({
        id: "sum1",
        turnId: "turn-a",
        segType: "summary",
        content: "",
        seqNo: 2,
        createdAt: 2000,
      }),
    ];
    const history = buildHistoryFromSegments(segments);
    expect(history).toHaveLength(1);
    expect(history[0].content).toBe("question");
  });
});
