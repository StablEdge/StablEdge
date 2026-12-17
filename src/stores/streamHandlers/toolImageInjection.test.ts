/**
 * `tool_result_reminder` 帧上的 `image_injection`：产图调用当时的附图决定存进结果段 metadata，
 * 下一轮作为 tool 历史项的 `additional_kwargs.image_injection` 交回（sidecar 从缓存重建附图）。
 * 卡片仍显示完整 `output`；形状不对的决定丢弃（sidecar 退回重算）。
 */
import { describe, expect, it, vi } from "vitest";
import {
  readToolImageInjection,
  TOOL_IMAGE_INJECTION_FIELD,
} from "../../entities/chat/toolImageInjection";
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
const CALL = { tool: "view_image", call_id: "call-1", input: '{"paths":["C:/a.png"]}' };
const OUTPUT = "已请求查看 1 张图片";
const DECISION = { text: "[系统自动附图] 以下 1 张图片……\n1. C:/a.png", paths: ["C:/a.png"] };

function createCtx() {
  const state = {
    segmentsByThread: { [TID]: [createSegment(TID, "turn-user-1", 1, "user", "user", "看")] },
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
  const local = createStreamLocalState();
  handleToolStart(CALL, ctx, local);
  handleToolResult({ ...CALL, output: OUTPUT }, ctx, local);
  return { ctx, state };
}

function toolEntry(state: ChatState) {
  return buildHistoryFromSegments(state.segmentsByThread[TID]).find(
    (entry) => entry.type === "tool",
  );
}

describe("tool_result_reminder image_injection", () => {
  it("stores the decision and hands it back on the tool history entry", () => {
    const { ctx, state } = createCtx();
    handleToolResultReminder(
      { call_id: CALL.call_id, reminder: "", [TOOL_IMAGE_INJECTION_FIELD]: DECISION },
      ctx,
    );

    const entry = toolEntry(state);
    expect(entry).toMatchObject({ content: OUTPUT });
    expect(entry?.additional_kwargs).toEqual({ [TOOL_IMAGE_INJECTION_FIELD]: DECISION });
    expect(entry).not.toHaveProperty("definition_reminder");
  });

  it("keeps an empty decision (nothing was attached) so replay attaches nothing", () => {
    const { ctx, state } = createCtx();
    const none = { text: "", paths: [] };
    handleToolResultReminder({ call_id: CALL.call_id, [TOOL_IMAGE_INJECTION_FIELD]: none }, ctx);

    expect(toolEntry(state)?.additional_kwargs).toEqual({ [TOOL_IMAGE_INJECTION_FIELD]: none });
  });

  it("drops malformed decisions and leaves old entries unchanged", () => {
    const { ctx, state } = createCtx();
    handleToolResultReminder(
      { call_id: CALL.call_id, [TOOL_IMAGE_INJECTION_FIELD]: { text: "x", paths: [1] } },
      ctx,
    );

    expect(toolEntry(state)).not.toHaveProperty("additional_kwargs");
    expect(readToolImageInjection(["x"])).toBeUndefined();
    expect(readToolImageInjection({ text: 1, paths: [] })).toBeUndefined();
  });
});
