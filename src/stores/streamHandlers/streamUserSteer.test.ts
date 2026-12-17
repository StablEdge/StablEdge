/**
 * 主对话运行中插话（`user_steer_applied`）的写段、换回合、去重与回放顺序。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { isUserSteerTurnId, userSteerIdOf } from "../../entities/chat/userSteer";
import type { ChatState } from "../chatState";
import { buildHistoryFromSegments } from "../historyAssembly";
import { useQueuedMessageStore } from "../queuedMessageStore";
import { createSegment } from "../renderTurns";
import { appendAssistantSegment, type StreamContext } from "./streamSegments";
import { findTurnUserSegment, handleUserMessageDefinition } from "./streamDefinition";
import { handleUserSteerApplied, resumeUserSteerContext } from "./streamUserSteer";
import { handleStreamEnd } from "./streamEnd";

// 部分替换：保留真实导出，换一种导入链时加载期用到的其他导出不会缺失。
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: vi.fn(),
}));
vi.mock("./streamNotifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./streamNotifications")>()),
  notifyStreamCompleted: vi.fn(),
  notifyFocusReply: vi.fn(),
}));
vi.mock("../../flavor/teamSkills", async (importOriginal) => {
  const { TEAM_SKILLS } = await importOriginal<typeof import("../../flavor/teamSkills")>();
  return { TEAM_SKILLS: { ...TEAM_SKILLS, noteCatalogRevisionHint: vi.fn() } };
});

const TID = "thread-1";
const ROOT = "turn-assistant-1";
const STREAM = "stream-1";
const STEER_STATE = { v: 1, keys: { time: "sha256:t" } };

function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [TID]: initial },
    streamingByThread: { [TID]: { turnId: ROOT, streamId: STREAM } },
    activeThreadId: TID,
    statusTextByThread: {},
    completedUnreadThreadIds: [],
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    streamId: STREAM,
    assistantTurnId: ROOT,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { state, ctx };
}

/** 一轮做到一半：用户提问 → 助手调了一次工具、结果已回。 */
function midToolTurn(): ChatSegment[] {
  return [
    createSegment(TID, "turn-user-1", 1, "user", "user", "改一下配置"),
    createSegment(TID, ROOT, 2, "assistant", "tool_call", '{"path":"a.json"}', {
      toolCallId: "call-1",
      toolName: "read_file",
      modelIterationId: "iter-1",
    }),
    createSegment(TID, ROOT, 3, "assistant", "tool_result", "{}", {
      toolCallId: "call-1",
      toolName: "read_file",
      modelIterationId: "iter-1",
    }),
  ];
}

function appliedFrame(steerId: string, content = "顺便把端口改成 8080") {
  return {
    type: "user_steer_applied",
    steer_id: steerId,
    content,
    model_content: `<head/>${content}<foot/>`,
    definition_state: STEER_STATE,
  };
}

beforeEach(() => {
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
});

describe("user_steer_applied", () => {
  it("writes a standalone steer user segment, dequeues it and moves later output to a new turn", () => {
    useQueuedMessageStore.getState().enqueue(TID, { content: "顺便把端口改成 8080" });
    const [item] = useQueuedMessageStore.getState().queueByThread[TID];
    useQueuedMessageStore.getState().setSteering(TID, item.id, true);
    const { state, ctx } = createCtx(midToolTurn());

    handleUserSteerApplied(appliedFrame(item.id), ctx);
    appendAssistantSegment(ctx, "assistant_final", "好的，已改成 8080", {
      modelIterationId: "iter-2",
    });

    const segs = state.segmentsByThread[TID];
    const steer = segs[3];
    expect(steer).toMatchObject({ role: "user", segType: "user", content: "顺便把端口改成 8080" });
    expect(userSteerIdOf(steer)).toBe(item.id);
    expect(steer.metadata).toMatchObject({
      modelContent: "<head/>顺便把端口改成 8080<foot/>",
      definitionState: STEER_STATE,
    });
    expect(isUserSteerTurnId(steer.turnId)).toBe(true);
    expect(segs[4]).toMatchObject({ turnId: `${ROOT}-run-1`, content: "好的，已改成 8080" });
    expect(ctx.assistantTurnId).toBe(`${ROOT}-run-1`);
    expect(ctx.rootAssistantTurnId).toBe(ROOT);
    expect(state.streamingByThread[TID].turnId).toBe(`${ROOT}-run-1`);
    expect(useQueuedMessageStore.getState().queueByThread[TID]).toEqual([]);
    expect(useQueuedMessageStore.getState().steeringByThread[TID]).toEqual({});
  });

  it("replays in the order the model saw: ai(tool_calls) → tool → human → ai", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleUserSteerApplied(appliedFrame("steer-1"), ctx);
    appendAssistantSegment(ctx, "assistant_final", "好的", { modelIterationId: "iter-2" });

    const history = buildHistoryFromSegments(state.segmentsByThread[TID]);
    expect(history.map((entry) => entry.type)).toEqual(["human", "ai", "tool", "human", "ai"]);
    expect(history[3]).toMatchObject({
      content: "<head/>顺便把端口改成 8080<foot/>",
      definition_state: STEER_STATE,
    });
  });

  it("ignores a duplicate frame for the same steer id", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleUserSteerApplied(appliedFrame("steer-1"), ctx);
    const afterFirst = state.segmentsByThread[TID];
    handleUserSteerApplied(appliedFrame("steer-1"), ctx);

    expect(state.segmentsByThread[TID]).toBe(afterFirst);
    expect(ctx.assistantTurnId).toBe(`${ROOT}-run-1`);
  });

  it("numbers consecutive steers and ignores malformed frames", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleUserSteerApplied({ type: "user_steer_applied", steer_id: "x" }, ctx);
    expect(state.segmentsByThread[TID]).toHaveLength(3);

    handleUserSteerApplied(appliedFrame("steer-1", "一"), ctx);
    handleUserSteerApplied(appliedFrame("steer-2", "二"), ctx);
    expect(ctx.assistantTurnId).toBe(`${ROOT}-run-2`);
    expect(state.segmentsByThread[TID].filter((s) => userSteerIdOf(s))).toHaveLength(2);
  });

  it("resumes on the latest run turn when re-attaching to a stream that already took a steer", () => {
    const { ctx } = createCtx(midToolTurn());
    handleUserSteerApplied(appliedFrame("steer-1"), ctx);
    const { ctx: reattached } = createCtx(ctx.get().segmentsByThread[TID]);

    resumeUserSteerContext(reattached);
    expect(reattached.assistantTurnId).toBe(`${ROOT}-run-1`);
    expect(reattached.rootAssistantTurnId).toBe(ROOT);
  });
});

describe("stream end after a steer", () => {
  it("stamps endedAt on run turns too and restores unconsumed steers from done", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleUserSteerApplied(appliedFrame("steer-1"), ctx);
    appendAssistantSegment(ctx, "assistant_final", "完成", { modelIterationId: "iter-2" });
    useQueuedMessageStore.getState().enqueue(TID, { content: "没赶上" });
    const [late] = useQueuedMessageStore.getState().queueByThread[TID];
    useQueuedMessageStore.getState().setSteering(TID, late.id, true);

    handleStreamEnd({ type: "done", unconsumed_steer_ids: [late.id] }, ctx);

    const segs = state.segmentsByThread[TID];
    const run = segs.find((segment) => segment.turnId === `${ROOT}-run-1`);
    expect(run?.metadata?.endedAt).toEqual(expect.any(Number));
    expect(segs[1].metadata?.endedAt).toEqual(expect.any(Number));
    expect(state.streamingByThread[TID]).toBeUndefined();
    expect(useQueuedMessageStore.getState().steeringByThread[TID]?.[late.id]).toBeUndefined();
    expect(useQueuedMessageStore.getState().queueByThread[TID].map((m) => m.id)).toEqual([late.id]);
  });

  it("drops an empty final placeholder of the run turn on error", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleUserSteerApplied(appliedFrame("steer-1"), ctx);
    appendAssistantSegment(ctx, "assistant_final", "");

    handleStreamEnd({ type: "error", message: "boom" }, ctx);

    const segs = state.segmentsByThread[TID];
    expect(segs.some((segment) => segment.turnId === `${ROOT}-run-1`)).toBe(false);
    expect(segs.filter((segment) => userSteerIdOf(segment))).toHaveLength(1);
  });
});

describe("findTurnUserSegment with steers", () => {
  it("never picks a steer segment as this turn's user message", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleUserSteerApplied(appliedFrame("steer-1"), ctx);
    const segs = state.segmentsByThread[TID];

    expect(findTurnUserSegment(segs, ROOT)?.turnId).toBe("turn-user-1");

    // 插话后才到的 user_message_definition 仍写回轮初那条用户段，不改插话段。
    handleUserMessageDefinition({ model_content: "改一下配置 + head", definition_state: {} }, ctx);
    const after = state.segmentsByThread[TID];
    expect(after[0].metadata?.modelContent).toBe("改一下配置 + head");
    expect(after[3].metadata?.modelContent).toBe("<head/>顺便把端口改成 8080<foot/>");
  });
});
