/**
 * `tool_result` 帧上的 `model_content`：单条超限的结果随结果帧直接带模型看到的截断版，
 * 随后的 `tool_result_reminder` 帧丢了，重建的历史也带着它（sidecar 优先用它回放）；
 * reminder 帧到了（本批预算再裁剪）则以 reminder 帧那份为准。卡片仍显示完整 `output`。
 */
import { describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import { buildHistoryFromSegments } from "../historyAssembly";
import { createSegment } from "../renderTurns";
import { handleToolResultReminder } from "./streamDefinition";
import { createStreamLocalState, type StreamContext } from "./streamSegments";
import { handleToolResult, handleToolStart } from "./streamTool";

vi.mock("./fileRefresh", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./fileRefresh")>()),
  scheduleFileMutationRefresh: vi.fn(),
}));

const TID = "thread-1";
const TURN = "turn-assistant-1";
const CALL = { tool: "pdf_read", call_id: "call-1", input: '{"path":"a.pdf"}' };
const FULL = "全文……";
const SINGLE = "头…[single]…尾";
const BUDGET = "头…[budget]…尾";

function createCtx() {
  const state = {
    segmentsByThread: { [TID]: [createSegment(TID, "turn-user-1", 1, "user", "user", "读")] },
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { ctx, state, local: createStreamLocalState() };
}

function toolEntry(state: ChatState) {
  return buildHistoryFromSegments(state.segmentsByThread[TID]).find(
    (entry) => entry.type === "tool",
  );
}

describe("tool_result model_content", () => {
  it("replays the truncated text even when the reminder frame never arrives", () => {
    const { ctx, state, local } = createCtx();
    handleToolStart(CALL, ctx, local);
    handleToolResult({ ...CALL, output: FULL, model_content: SINGLE }, ctx, local);

    const result = state.segmentsByThread[TID].find((s) => s.segType === "tool_result");
    expect(result?.content).toBe(FULL);
    expect(toolEntry(state)).toMatchObject({ content: FULL, model_content: SINGLE });
  });

  it("lets the reminder frame's budget-trimmed text override the result frame's", () => {
    const { ctx, state, local } = createCtx();
    handleToolStart(CALL, ctx, local);
    handleToolResult({ ...CALL, output: FULL, model_content: SINGLE }, ctx, local);
    handleToolResultReminder({ call_id: CALL.call_id, reminder: "", model_content: BUDGET }, ctx);

    expect(toolEntry(state)).toMatchObject({ model_content: BUDGET });
  });

  it("adds nothing for results that fit", () => {
    const { ctx, state, local } = createCtx();
    handleToolStart(CALL, ctx, local);
    handleToolResult({ ...CALL, output: FULL }, ctx, local);

    expect(toolEntry(state)).not.toHaveProperty("model_content");
  });
});
