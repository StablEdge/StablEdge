/**
 * 轮中送达（`midround_delivery_applied`）的写段、换回合、去重、中止与重载恢复。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MID_ROUND_DELIVERY_METADATA_KEY,
  midRoundDeliveryOf,
} from "../../entities/chat/midRoundDelivery";
import type { ChatSegment } from "../../entities/chat/types";
import { userSteerIdOf } from "../../entities/chat/userSteer";
import {
  MID_ROUND_DELIVERY_EVENT,
  MID_ROUND_DELIVERY_ORIGIN,
  MID_ROUND_DELIVERY_SCHEMA_VERSION,
} from "../../generated/midRoundDeliveryProtocol";
import {
  EN_QUESTION_WAKE,
  EN_RESULTS_FOOTER,
  EN_SUBAGENT_HEADER,
  EN_SUBAGENT_WAKE,
} from "../../features/background-subagents/wakeTextTestFixtures";
import { isSystemTurn } from "../../features/chat/system-turn/systemTurn";
import { SSE_AGENT_EVENT } from "../../platform/events";
import type { ChatState } from "../chatState";
import { buildHistoryFromSegments } from "../historyAssembly";
import { useQueuedMessageStore } from "../queuedMessageStore";
import { buildRenderTurns, createSegment } from "../renderTurns";
import { handleStreamEnd } from "./streamEnd";
import {
  handleMidRoundDeliveryApplied,
  MID_ROUND_INJECTION_HANDLERS,
} from "./streamMidRoundDelivery";
import { appendAssistantSegment, type StreamContext } from "./streamSegments";
import { handleUserSteerApplied } from "./streamUserSteer";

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

const TID = "thread-mid";
const ROOT = "turn-assistant-1";
const STREAM = "stream-mid";
const FAILED_WAKE = [
  EN_SUBAGENT_HEADER,
  '### researcher "查价" · failed · took 0:05\nworker_id: w2\n\n接口超时',
  EN_RESULTS_FOOTER,
].join("\n\n");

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
    createSegment(TID, "turn-user-1", 1, "user", "user", "查一下定价"),
    createSegment(TID, ROOT, 2, "assistant", "tool_call", "{}", {
      toolCallId: "call-1",
      toolName: "delegate",
      modelIterationId: "iter-1",
    }),
    createSegment(TID, ROOT, 3, "assistant", "tool_result", "{}", {
      toolCallId: "call-1",
      toolName: "delegate",
      modelIterationId: "iter-1",
    }),
  ];
}

function deliveryFrame(id: string, content = EN_SUBAGENT_WAKE, workerIds = ["w1"]) {
  return {
    type: MID_ROUND_DELIVERY_EVENT.MIDROUND_DELIVERY_APPLIED,
    schema_version: MID_ROUND_DELIVERY_SCHEMA_VERSION,
    delivery_id: id,
    system_origin: MID_ROUND_DELIVERY_ORIGIN.SUBAGENT_RESULTS,
    content,
    model_content: `<head/>${content}<foot/>`,
    worker_ids: workerIds,
  };
}

const deliveries = (segs: ChatSegment[]) => segs.filter((segment) => midRoundDeliveryOf(segment));

beforeEach(() => {
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
});

describe("midround_delivery_applied", () => {
  it("is registered next to user_steer_applied in the injection handler table", () => {
    expect(MID_ROUND_INJECTION_HANDLERS[SSE_AGENT_EVENT.MIDROUND_DELIVERY_APPLIED]).toBe(
      handleMidRoundDeliveryApplied,
    );
    expect(MID_ROUND_INJECTION_HANDLERS[SSE_AGENT_EVENT.USER_STEER_APPLIED]).toBe(
      handleUserSteerApplied,
    );
  });

  it("writes a system user segment with the marker and moves later output to a new turn", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleMidRoundDeliveryApplied(deliveryFrame("d1"), ctx);
    appendAssistantSegment(ctx, "assistant_final", "结论已收到", { modelIterationId: "iter-2" });

    const segs = state.segmentsByThread[TID];
    const delivery = segs[3];
    expect(delivery).toMatchObject({
      id: `seg-${TID}-4`,
      turnId: `${ROOT}-steer-1`,
      role: "user",
      segType: "user",
      content: EN_SUBAGENT_WAKE,
    });
    expect(delivery.metadata).toEqual({
      systemOrigin: MID_ROUND_DELIVERY_ORIGIN.SUBAGENT_RESULTS,
      [MID_ROUND_DELIVERY_METADATA_KEY]: { delivery_id: "d1", worker_ids: ["w1"] },
      modelContent: `<head/>${EN_SUBAGENT_WAKE}<foot/>`,
    });
    expect(userSteerIdOf(delivery)).toBeNull();
    expect(segs[4]).toMatchObject({ turnId: `${ROOT}-run-1`, content: "结论已收到" });
    expect(ctx.assistantTurnId).toBe(`${ROOT}-run-1`);
    expect(state.streamingByThread[TID].turnId).toBe(`${ROOT}-run-1`);
  });

  it("ignores a duplicate frame for the same delivery id", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleMidRoundDeliveryApplied(deliveryFrame("d1"), ctx);
    const afterFirst = state.segmentsByThread[TID];
    handleMidRoundDeliveryApplied(deliveryFrame("d1"), ctx);

    expect(state.segmentsByThread[TID]).toBe(afterFirst);
    expect(ctx.assistantTurnId).toBe(`${ROOT}-run-1`);
  });

  it.each([
    ["wrong schema version", { schema_version: 2 }],
    ["blank delivery id", { delivery_id: "" }],
    ["missing model content", { model_content: undefined }],
    ["unknown origin", { system_origin: "mystery_origin" }],
    ["peer origin without letters", { system_origin: MID_ROUND_DELIVERY_ORIGIN.PEER_MESSAGE }],
    [
      "peer origin with malformed letters only",
      { system_origin: MID_ROUND_DELIVERY_ORIGIN.PEER_MESSAGE, peer_messages: [{ id: "" }] },
    ],
  ])("drops a malformed frame (%s)", (_label, patch) => {
    const { state, ctx } = createCtx(midToolTurn());
    handleMidRoundDeliveryApplied({ ...deliveryFrame("d1"), ...patch }, ctx);
    expect(state.segmentsByThread[TID]).toHaveLength(3);
    expect(ctx.assistantTurnId).toBe(ROOT);
  });

  it("numbers several deliveries and steers in one turn on a shared run counter", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleMidRoundDeliveryApplied(deliveryFrame("d1"), ctx);
    handleMidRoundDeliveryApplied(deliveryFrame("d2", EN_QUESTION_WAKE, ["w9"]), ctx);
    handleUserSteerApplied(
      { type: "user_steer_applied", steer_id: "s1", content: "顺便看下团队版" },
      ctx,
    );
    handleMidRoundDeliveryApplied(deliveryFrame("d3", FAILED_WAKE, ["w2"]), ctx);

    const segs = state.segmentsByThread[TID];
    expect(deliveries(segs).map((segment) => segment.turnId)).toEqual([
      `${ROOT}-steer-1`,
      `${ROOT}-steer-2`,
      `${ROOT}-steer-4`,
    ]);
    expect(segs.find((segment) => userSteerIdOf(segment))?.turnId).toBe(`${ROOT}-steer-3`);
    expect(ctx.assistantTurnId).toBe(`${ROOT}-run-4`);
  });

  it("keeps the delivered segment when the turn is then aborted", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleMidRoundDeliveryApplied(deliveryFrame("d1"), ctx);
    appendAssistantSegment(ctx, "assistant_final", "", { modelIterationId: "iter-2" });

    handleStreamEnd({ type: "done", reason: "aborted" }, ctx);

    const segs = state.segmentsByThread[TID];
    expect(deliveries(segs)).toHaveLength(1);
    expect(state.streamingByThread[TID]).toBeUndefined();
  });
});

const LETTER = {
  id: "pm_1",
  chain_id: "chain_1",
  from_thread_id: "thread-a",
  from_title: "维护者",
  from_workspace_uuid: null,
  to_thread_id: TID,
  in_reply_to: null,
  hop: 0,
  body: "停一下，方向不对",
  created_at_ms: 1,
};

function peerFrame(id: string) {
  return {
    ...deliveryFrame(id, LETTER.body, []),
    system_origin: MID_ROUND_DELIVERY_ORIGIN.PEER_MESSAGE,
    peer_messages: [LETTER, { id: "broken" }],
  };
}

describe("peer steer delivered mid-round", () => {
  it("writes a letter segment the bubble and question source read like a queued letter", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleMidRoundDeliveryApplied(peerFrame("psteer_1"), ctx);
    const reloaded = JSON.parse(JSON.stringify(state.segmentsByThread[TID])) as ChatSegment[];
    const segment = reloaded[3];
    expect(segment.content).toBe(LETTER.body);
    expect(segment.metadata).toMatchObject({
      systemOrigin: MID_ROUND_DELIVERY_ORIGIN.PEER_MESSAGE,
      [MID_ROUND_DELIVERY_METADATA_KEY]: { delivery_id: "psteer_1", worker_ids: [] },
      peerMessages: [LETTER],
    });
    const turn = buildRenderTurns(reloaded).find((item) => item.turnId === `${ROOT}-steer-1`);
    expect(turn).toMatchObject({ midRound: true, userSegmentId: segment.id });
    expect(turn && isSystemTurn(turn)).toBe(true);
  });

  it("keeps subagent deliveries free of letter metadata", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleMidRoundDeliveryApplied({ ...deliveryFrame("d1"), peer_messages: [LETTER] }, ctx);
    expect(state.segmentsByThread[TID][3].metadata).not.toHaveProperty("peerMessages");
  });
});

describe("midround delivery after reload", () => {
  it("restores a system turn with the marker, segment id and model content from storage", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleMidRoundDeliveryApplied(deliveryFrame("d1", FAILED_WAKE, ["w2"]), ctx);
    appendAssistantSegment(ctx, "assistant_final", "子代理失败了，我来接手", {
      modelIterationId: "iter-2",
    });
    const reloaded = JSON.parse(JSON.stringify(state.segmentsByThread[TID])) as ChatSegment[];

    const turn = buildRenderTurns(reloaded).find((item) => item.turnId === `${ROOT}-steer-1`);
    expect(turn).toMatchObject({
      role: "user",
      midRound: true,
      systemOrigin: MID_ROUND_DELIVERY_ORIGIN.SUBAGENT_RESULTS,
      userSegmentId: `seg-${TID}-4`,
      userText: FAILED_WAKE,
    });
    expect(turn && isSystemTurn(turn)).toBe(true);
    const plain = buildRenderTurns(reloaded).find((item) => item.turnId === "turn-user-1");
    expect(plain?.midRound).toBeUndefined();

    const history = buildHistoryFromSegments(reloaded);
    expect(history.map((entry) => entry.type)).toEqual(["human", "ai", "tool", "human", "ai"]);
    expect(history[3]).toMatchObject({ content: `<head/>${FAILED_WAKE}<foot/>` });
  });
});
