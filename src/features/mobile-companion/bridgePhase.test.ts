import { beforeEach, describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import {
  PHASE_MIN_INTERVAL_MS,
  gatePhase,
  phaseOf,
  realToolName,
  resetPhaseGateForTest,
  takePhaseHeld,
} from "./bridgePhase";

let seq = 0;
const seg = (partial: Partial<ChatSegment>): ChatSegment =>
  ({
    id: `s${++seq}`,
    threadId: "t1",
    turnId: "turn",
    seqNo: seq,
    createdAt: seq,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    ...partial,
  }) as ChatSegment;

describe("phaseOf", () => {
  const user = seg({ segType: "user", role: "user", content: "hi" });

  it("is null when not running and waiting when a need is open", () => {
    expect(phaseOf([user], false, false)).toBeNull();
    expect(phaseOf([user], true, true)).toEqual({ kind: "waiting" });
  });

  it("reports the running tool and unwraps call_deferred_tool", () => {
    const call = seg({ segType: "tool_call", toolCallId: "c1", toolName: "terminal" });
    expect(phaseOf([user, call], true, false)).toEqual({ kind: "tool", tool: "terminal" });
    const deferred = seg({
      segType: "tool_call",
      toolCallId: "c2",
      toolName: "call_deferred_tool",
      content: '{"name":"office","arguments":{"act',
    });
    expect(phaseOf([user, deferred], true, false)).toEqual({ kind: "tool", tool: "office" });
  });

  it("goes back to thinking once the tool returned, writing while text streams", () => {
    const call = seg({ segType: "tool_call", toolCallId: "c1", toolName: "web_search" });
    const result = seg({ segType: "tool_result", toolCallId: "c1", toolName: "web_search" });
    expect(phaseOf([user, call, result], true, false)).toEqual({ kind: "thinking" });
    const text = seg({ content: "答" });
    expect(phaseOf([user, call, result, text], true, false)).toEqual({ kind: "writing" });
    expect(phaseOf([user], true, false)).toEqual({ kind: "thinking" });
  });

  it("parses complete deferred args", () => {
    expect(realToolName("call_deferred_tool", '{"name":"cicd","arguments":{}}')).toBe("cicd");
    expect(realToolName("call_deferred_tool", "{")).toBe("call_deferred_tool");
  });
});

describe("gatePhase", () => {
  beforeEach(resetPhaseGateForTest);

  it("holds rapid changes for a second but lets the stop through", () => {
    const tool = { kind: "tool" as const, tool: "terminal" };
    expect(gatePhase("t1", { kind: "thinking" }, 0)).toEqual({ kind: "thinking" });
    expect(gatePhase("t1", tool, 100)).toEqual({ kind: "thinking" });
    expect(takePhaseHeld()).toBe(true);
    expect(gatePhase("t1", tool, PHASE_MIN_INTERVAL_MS + 1)).toEqual(tool);
    expect(gatePhase("t1", null, PHASE_MIN_INTERVAL_MS + 2)).toBeNull();
    expect(takePhaseHeld()).toBe(false);
  });
});
