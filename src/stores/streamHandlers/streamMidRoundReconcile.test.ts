/**
 * 轮中送达的收尾对账：done / error（含宿主断流、停止时合成的）收尾帧带送达清单，
 * 帧丢了就补写，补写与正常帧同时到达只落一段。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MID_ROUND_LEDGER_FIELD,
  midRoundDeliveryOf,
  parseMidRoundDeliveryLedger,
} from "../../entities/chat/midRoundDelivery";
import type { ChatSegment } from "../../entities/chat/types";
import {
  MID_ROUND_DELIVERY_EVENT,
  MID_ROUND_DELIVERY_ORIGIN,
  MID_ROUND_DELIVERY_SCHEMA_VERSION,
} from "../../generated/midRoundDeliveryProtocol";
import type { ChatState } from "../chatState";
import { buildHistoryFromSegments } from "../historyAssembly";
import { useQueuedMessageStore } from "../queuedMessageStore";
import { createSegment } from "../renderTurns";
import { handleStreamEnd } from "./streamEnd";
import { handleMidRoundDeliveryApplied } from "./streamMidRoundDelivery";
import { settleMidRoundDeliveries } from "./streamMidRoundReconcile";
import { appendAssistantSegment, type StreamContext } from "./streamSegments";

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

const TID = "thread-mid-reconcile";
const ROOT = "turn-assistant-r";
const STREAM = "stream-mid-reconcile";

function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [TID]: initial },
    streamingByThread: { [TID]: { turnId: ROOT, streamId: STREAM } },
    activeThreadId: TID,
    statusTextByThread: {},
    completedUnreadThreadIds: [],
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const scheduleSave = vi.fn();
  const ctx = {
    threadId: TID,
    streamId: STREAM,
    assistantTurnId: ROOT,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave,
  } as unknown as StreamContext;
  return { state, ctx, scheduleSave };
}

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

function delivery(id: string, content = `结论 ${id}`) {
  return {
    type: MID_ROUND_DELIVERY_EVENT.MIDROUND_DELIVERY_APPLIED,
    schema_version: MID_ROUND_DELIVERY_SCHEMA_VERSION,
    delivery_id: id,
    system_origin: MID_ROUND_DELIVERY_ORIGIN.SUBAGENT_RESULTS,
    content,
    model_content: `<head/>${content}<foot/>`,
    worker_ids: ["w1"],
  };
}

const deliveriesOf = (segs: ChatSegment[]) => segs.filter((segment) => midRoundDeliveryOf(segment));
const idsOf = (segs: ChatSegment[]) =>
  deliveriesOf(segs).map((segment) => midRoundDeliveryOf(segment)?.delivery_id);

beforeEach(() => {
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
});

describe("parseMidRoundDeliveryLedger", () => {
  it("reads the protocol field, drops malformed items and duplicate ids", () => {
    expect(MID_ROUND_LEDGER_FIELD).toBe("midround_deliveries");
    const evt = {
      [MID_ROUND_LEDGER_FIELD]: [
        delivery("d1"),
        { ...delivery("d2"), schema_version: 9 },
        delivery("d1"),
        "x",
      ],
    };
    expect(parseMidRoundDeliveryLedger(evt).map((item) => item.delivery_id)).toEqual(["d1"]);
    expect(parseMidRoundDeliveryLedger({})).toEqual([]);
    expect(parseMidRoundDeliveryLedger({ [MID_ROUND_LEDGER_FIELD]: "nope" })).toEqual([]);
  });
});

describe("settleMidRoundDeliveries", () => {
  it("does nothing without a ledger or when every delivery already has a segment", () => {
    const { state, ctx } = createCtx(midToolTurn());
    expect(settleMidRoundDeliveries({ type: "done" }, ctx)).toBe(0);
    handleMidRoundDeliveryApplied(delivery("d1"), ctx);
    const before = state.segmentsByThread[TID];
    expect(
      settleMidRoundDeliveries({ type: "done", [MID_ROUND_LEDGER_FIELD]: [delivery("d1")] }, ctx),
    ).toBe(0);
    expect(state.segmentsByThread[TID]).toBe(before);
  });

  it("appends only the missing ones after the existing steer numbering", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleMidRoundDeliveryApplied(delivery("d1"), ctx);
    appendAssistantSegment(ctx, "assistant_final", "答复", { modelIterationId: "iter-2" });

    const written = settleMidRoundDeliveries(
      { type: "done", [MID_ROUND_LEDGER_FIELD]: [delivery("d1"), delivery("d2"), delivery("d3")] },
      ctx,
    );

    expect(written).toBe(2);
    const segs = state.segmentsByThread[TID];
    expect(idsOf(segs)).toEqual(["d1", "d2", "d3"]);
    expect(deliveriesOf(segs).map((segment) => segment.turnId)).toEqual([
      `${ROOT}-steer-1`,
      `${ROOT}-steer-2`,
      `${ROOT}-steer-3`,
    ]);
    // 补写的排在本轮末尾，带模型全文，下一轮历史照常回放。
    expect(segs.at(-1)?.metadata?.modelContent).toBe("<head/>结论 d3<foot/>");
    expect(ctx.steerRun).toBe(3);
  });
});

describe("handleStreamEnd reconciles mid-round deliveries", () => {
  it("writes a delivery whose frame was lost from the done frame and saves it", () => {
    const { state, ctx, scheduleSave } = createCtx(midToolTurn());
    appendAssistantSegment(ctx, "assistant_final", "答复", { modelIterationId: "iter-2" });

    handleStreamEnd({ type: "done", [MID_ROUND_LEDGER_FIELD]: [delivery("d1")] }, ctx);

    const segs = state.segmentsByThread[TID];
    expect(idsOf(segs)).toEqual(["d1"]);
    expect(deliveriesOf(segs)[0]).toMatchObject({
      turnId: `${ROOT}-steer-1`,
      role: "user",
      segType: "user",
      content: "结论 d1",
    });
    const saved = scheduleSave.mock.calls.at(-1)?.[1] as ChatSegment[];
    expect(idsOf(saved)).toEqual(["d1"]);
    const history = buildHistoryFromSegments(saved);
    expect(history.at(-1)).toMatchObject({ type: "human", content: "<head/>结论 d1<foot/>" });
  });

  it("does not write twice when the frame and the terminal ledger both arrive", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleMidRoundDeliveryApplied(delivery("d1"), ctx);
    appendAssistantSegment(ctx, "assistant_final", "答复", { modelIterationId: "iter-2" });

    handleStreamEnd(
      { type: "done", [MID_ROUND_LEDGER_FIELD]: [delivery("d1"), delivery("d1")] },
      ctx,
    );

    expect(idsOf(state.segmentsByThread[TID])).toEqual(["d1"]);
  });

  it("recovers from the host-synthesized disconnect error frame", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleStreamEnd(
      {
        type: "error",
        code: "UPSTREAM_DISCONNECT",
        retryable: true,
        message: "agent_send_message.stream_eof: stream ended without done/error event",
        stream_id: STREAM,
        [MID_ROUND_LEDGER_FIELD]: [delivery("d1")],
      },
      ctx,
    );

    expect(idsOf(state.segmentsByThread[TID])).toEqual(["d1"]);
    expect(state.streamingByThread[TID]).toBeUndefined();
  });

  it("recovers from the host-synthesized aborted done frame", () => {
    const { state, ctx } = createCtx(midToolTurn());
    handleStreamEnd(
      { type: "done", reason: "aborted", [MID_ROUND_LEDGER_FIELD]: [delivery("d2")] },
      ctx,
    );
    expect(idsOf(state.segmentsByThread[TID])).toEqual(["d2"]);
  });

  it("skips the ledger of a stale stream's late terminal frame", () => {
    const { state, ctx } = createCtx(midToolTurn());
    state.streamingByThread[TID] = { turnId: "turn-newer", streamId: "stream-newer" } as never;
    handleStreamEnd({ type: "done", [MID_ROUND_LEDGER_FIELD]: [delivery("d1")] }, ctx);
    expect(idsOf(state.segmentsByThread[TID])).toEqual([]);
  });
});
