/** 宿主投影输入瘦身：段落只给尾巴与待处理段，没变的对话不再带段落。 */
import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import {
  HOST_INPUT_TAIL_SEGMENTS,
  RESOLVED_CARRY_MS,
  sentRecord,
  tailSegments,
  unchangedSince,
} from "./bridgeInputTail";

const THREAD = { id: "t1", title: "T" };
const NOW = 1_000_000;

let seq = 0;
const seg = (partial: Partial<ChatSegment> = {}): ChatSegment => ({
  id: `s${++seq}`,
  threadId: THREAD.id,
  turnId: "turn",
  seqNo: seq,
  createdAt: seq,
  role: "assistant",
  segType: "assistant_final",
  content: "",
  ...partial,
});

const filler = (count: number): ChatSegment[] => Array.from({ length: count }, () => seg());
const ids = (segments: readonly ChatSegment[]): string[] => segments.map((s) => s.id);

const approval = (status: string): ChatSegment =>
  seg({ segType: "tool_permission", metadata: { approvalId: `ap${seq}`, status } });
const question = (answer?: string): ChatSegment =>
  seg({ segType: "ask_question", metadata: { questionId: `q${seq}`, answer } });

describe("tailSegments", () => {
  it("keeps short conversations whole", () => {
    const segments = filler(5);
    const { segments: kept, extra } = tailSegments(segments, THREAD);
    expect(ids(kept)).toEqual(ids(segments));
    expect(extra.size).toBe(0);
  });

  it("keeps only the last segments of a long conversation", () => {
    const segments = filler(HOST_INPUT_TAIL_SEGMENTS + 30);
    const { segments: kept } = tailSegments(segments, THREAD);
    expect(kept).toHaveLength(HOST_INPUT_TAIL_SEGMENTS);
    expect(ids(kept)).toEqual(ids(segments.slice(30)));
  });

  it("also keeps pending approvals and questions before the tail, in order", () => {
    const pendingApproval = approval("pending");
    const pendingQuestion = question();
    const settled = [approval("approved"), question("{}")];
    const head = [pendingApproval, ...settled, pendingQuestion];
    const segments = [...head, ...filler(HOST_INPUT_TAIL_SEGMENTS)];
    const { segments: kept, extra } = tailSegments(segments, THREAD);
    expect(kept).toHaveLength(HOST_INPUT_TAIL_SEGMENTS + 2);
    expect(ids(kept.slice(0, 2))).toEqual([pendingApproval.id, pendingQuestion.id]);
    expect([...extra.entries()]).toEqual([
      [pendingApproval.id, null],
      [pendingQuestion.id, null],
    ]);
  });

  it("carries a just-settled segment for a while so the host can tell how it closed", () => {
    const pending = approval("pending");
    const segments = [pending, ...filler(HOST_INPUT_TAIL_SEGMENTS)];
    const first = tailSegments(segments, THREAD, undefined, NOW);
    const settled = { ...pending, metadata: { ...pending.metadata, status: "approved" } };
    const later = [settled, ...segments.slice(1)];
    const second = tailSegments(later, THREAD, first.extra, NOW);
    expect(ids(second.segments)[0]).toBe(pending.id);
    expect(second.extra.get(pending.id)).toBe(NOW);
    const still = tailSegments(later, THREAD, second.extra, NOW + RESOLVED_CARRY_MS - 1);
    expect(ids(still.segments)[0]).toBe(pending.id);
    const gone = tailSegments(later, THREAD, still.extra, NOW + RESOLVED_CARRY_MS);
    expect(gone.segments).toHaveLength(HOST_INPUT_TAIL_SEGMENTS);
    expect(gone.extra.size).toBe(0);
  });
});

describe("unchangedSince", () => {
  it("treats the very same segment array as unchanged", () => {
    const segments = filler(3);
    const sent = sentRecord(segments, new Map());
    expect(unchangedSince(sent, segments)).toBe(true);
    expect(unchangedSince(undefined, segments)).toBe(false);
  });

  it("sees a new array, a longer array or a replaced last segment as changed", () => {
    const segments = filler(3);
    const sent = sentRecord(segments, new Map());
    expect(unchangedSince(sent, [...segments])).toBe(false);
    const grown = [...segments];
    const record = sentRecord(grown, new Map());
    grown.push(seg());
    expect(unchangedSince(record, grown)).toBe(false);
    const replaced = [...segments];
    const before = sentRecord(replaced, new Map());
    replaced[replaced.length - 1] = seg();
    expect(unchangedSince(before, replaced)).toBe(false);
  });
});
