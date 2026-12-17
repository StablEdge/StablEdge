import { describe, expect, it } from "vitest";
import { CALL_DEFERRED_TOOL_NAME } from "../../entities/chat/deferredTool";
import type { ChatSegment } from "../../entities/chat/segmentTypes";
import {
  AGENT_FOCUS_STEAL_WINDOW_MS,
  isAgentHoldingFocus,
  isFocusStealingToolCall,
} from "./islandAgentFocus";

const NOW = 1_000_000;
const TURN = "turn-a";

function seg(
  segType: "tool_call" | "tool_result",
  toolName: string,
  createdAt = NOW,
  content = "{}",
): ChatSegment {
  return {
    id: `${segType}-1`,
    threadId: "t",
    turnId: TURN,
    seqNo: 1,
    createdAt,
    role: "assistant",
    segType,
    content,
    toolCallId: "c1",
    toolName,
  };
}

describe("isFocusStealingToolCall", () => {
  it.each([
    ["browser", "{}", true],
    ["take_screenshot", "{}", false],
    ["terminal", "{}", false],
    ["plugin_worker", JSON.stringify({ method: "pc.click" }), true],
    ["plugin_worker", JSON.stringify({ method: "pc.ui_tree" }), false],
    ["plugin_worker", JSON.stringify({ method: "other.click" }), false],
    ["plugin_worker", "not json", false],
  ])("%s %s → %s", (name, input, expected) => {
    expect(isFocusStealingToolCall(name, input)).toBe(expected);
  });

  it("unwraps deferred calls", () => {
    const input = JSON.stringify({ name: "browser", arguments: { action: "open" } });
    expect(isFocusStealingToolCall(CALL_DEFERRED_TOOL_NAME, input)).toBe(true);
  });
});

describe("isAgentHoldingFocus", () => {
  const streaming = { turnId: TURN, streamId: "s" };

  it("holds while a stealing call is running in the current turn", () => {
    expect(
      isAgentHoldingFocus({ segments: [seg("tool_call", "browser")], streaming, now: NOW }),
    ).toBe(true);
  });

  it("does not hold for an unfinished call from a stream that is gone", () => {
    const segments = [seg("tool_call", "browser")];
    expect(isAgentHoldingFocus({ segments, streaming: undefined, now: NOW })).toBe(false);
  });

  it("holds only within the window after the result", () => {
    const segments = [seg("tool_call", "browser"), seg("tool_result", "browser", NOW)];
    const inside = NOW + AGENT_FOCUS_STEAL_WINDOW_MS - 1;
    const after = NOW + AGENT_FOCUS_STEAL_WINDOW_MS;
    expect(isAgentHoldingFocus({ segments, streaming, now: inside })).toBe(true);
    expect(isAgentHoldingFocus({ segments, streaming, now: after })).toBe(false);
  });
});
