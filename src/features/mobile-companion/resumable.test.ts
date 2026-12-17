import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { resumableOf } from "./resumable";

let seq = 0;
const seg = (partial: Partial<ChatSegment>): ChatSegment => ({
  id: `s${++seq}`,
  threadId: "t1",
  turnId: "a1",
  seqNo: seq,
  createdAt: seq,
  role: "assistant",
  segType: "assistant_final",
  content: "",
  ...partial,
});
const idle = { streaming: false, retryableError: false };

describe("resumableOf", () => {
  it("offers an interrupted complex plan with its current step", () => {
    const plan = seg({
      segType: "plan",
      metadata: {
        plan: {
          plan_id: "p1",
          title: "计划",
          todos: [
            { id: "x", content: "第一步" },
            { id: "y", content: "第二步" },
          ],
          harnessResume: {
            schemaVersion: 1,
            planId: "p1",
            revision: 7,
            lifecycle: "active",
            resumable: true,
            interrupted: true,
            currentTodoIndex: 1,
          },
        },
      },
    });
    expect(resumableOf({ segments: [plan], ...idle })).toEqual({
      kind: "harness",
      plan_id: "p1",
      revision: 7,
      todo: "第二步",
    });
    expect(resumableOf({ segments: [plan], streaming: true, retryableError: true })).toBeNull();
  });

  it("offers a model failure only while it is the last turn and a summary exists", () => {
    const summary = seg({ segType: "summary", content: "摘要", turnId: "c" });
    const failure = seg({ segType: "recoverable_model_failure", metadata: { modelKey: "m1" } });
    expect(resumableOf({ segments: [summary, failure], ...idle })).toEqual({
      kind: "model_failure",
      model_key: "m1",
    });
    expect(resumableOf({ segments: [failure], ...idle })).toBeNull();
    const later = seg({ turnId: "a2", content: "后来的回复" });
    expect(resumableOf({ segments: [summary, failure, later], ...idle })).toBeNull();
    const auto = seg({ segType: "recoverable_model_failure", metadata: { modelKey: "auto" } });
    expect(resumableOf({ segments: [summary, auto], ...idle })).toMatchObject({ model_key: null });
  });

  it("offers a plain continue after a retryable error or a tool that never returned", () => {
    const user = seg({ role: "user", segType: "user", turnId: "u1", content: "做事" });
    const call = seg({ segType: "tool_call", toolCallId: "c1", toolName: "terminal" });
    expect(resumableOf({ segments: [user, call], ...idle })).toEqual({ kind: "agent" });
    const result = seg({ segType: "tool_result", toolCallId: "c1" });
    expect(resumableOf({ segments: [user, call, result], ...idle })).toBeNull();
    expect(resumableOf({ segments: [user], ...idle })).toBeNull();
    expect(resumableOf({ segments: undefined, streaming: false, retryableError: true })).toEqual({
      kind: "agent",
    });
  });
});
