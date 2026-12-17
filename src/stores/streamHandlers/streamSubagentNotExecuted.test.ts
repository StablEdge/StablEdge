/**
 * 子代理面板的「未执行」：sidecar 把子图里被拦下的调用转成带 `executed: false` 的 worker_tool_result，
 * 子线程结果段 metadata 带上同一个键，buildRenderTurns 据此让卡片显示「未执行」；执行过的结果段不带。
 */
import { describe, expect, it, vi } from "vitest";
import { handleSubagentToolResult, handleSubagentToolStart } from "./streamSubagent";
import { EXECUTED_METADATA_KEY } from "./toolSegmentMetadata";
import type { StreamContext } from "./streamSegments";
import type { ChatState } from "../chatState";

vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(() => Promise.resolve({})),
  CommandError: { is: () => false },
}));

const SUB_TID = "subagent-w1";

function createCtx() {
  const state = { segmentsByThread: {} } as Partial<ChatState> as ChatState;
  const set = vi.fn((updater: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    Object.assign(state, typeof updater === "function" ? updater(state) : updater);
  });
  const ctx: StreamContext = {
    threadId: "thread-1",
    assistantTurnId: "turn-a",
    get: () => state,
    set,
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

function resultSegment(state: ChatState) {
  const results = state.segmentsByThread[SUB_TID].filter((seg) => seg.segType === "tool_result");
  expect(results).toHaveLength(1);
  return results[0];
}

const START = { worker_id: "w1", tool: "terminal", call_id: "c1", input: "{}" };
const BLOCKED = { worker_id: "w1", tool: "terminal", call_id: "c1", output: "BLOCKED" };

describe("handleSubagentToolResult executed flag", () => {
  it("stores executed: false from the frame on the tool_result segment metadata", () => {
    const { state, ctx } = createCtx();
    handleSubagentToolStart(START, ctx);
    handleSubagentToolResult({ ...BLOCKED, executed: false }, ctx);

    const seg = resultSegment(state);
    expect(seg.content).toBe("BLOCKED");
    expect(seg.metadata?.[EXECUTED_METADATA_KEY]).toBe(false);
  });

  it("leaves executed results without metadata.executed", () => {
    const { state, ctx } = createCtx();
    handleSubagentToolStart(START, ctx);
    handleSubagentToolResult({ ...BLOCKED, output: "ok" }, ctx);

    const seg = resultSegment(state);
    expect(seg.metadata?.[EXECUTED_METADATA_KEY]).toBeUndefined();
    expect("metadata" in seg).toBe(false);
  });

  it("merges metadata into the existing segment when the same call_id is resent", () => {
    const { state, ctx } = createCtx();
    handleSubagentToolStart(START, ctx);
    handleSubagentToolResult(BLOCKED, ctx);
    expect(resultSegment(state).metadata?.[EXECUTED_METADATA_KEY]).toBeUndefined();

    handleSubagentToolResult({ ...BLOCKED, output: "BLOCKED again", executed: false }, ctx);

    const seg = resultSegment(state);
    expect(seg.content).toBe("BLOCKED again");
    expect(seg.metadata?.[EXECUTED_METADATA_KEY]).toBe(false);
  });
});
