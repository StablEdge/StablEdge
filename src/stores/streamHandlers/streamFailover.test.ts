import { describe, expect, it } from "vitest";
import type { ChatSegment, WorkerGroupData } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";
import {
  handleModelFailover,
  handleNetworkRestored,
  handleNetworkWait,
  handleOutputLimitReached,
  handleWorkerModelFailover,
} from "./streamFailover";
import {
  failoverNoticePart,
  turnLabelModelKey,
} from "../../features/chat/model-failover/failoverParts";
import { buildRenderTurns, buildRenderTurnsIncremental } from "../renderTurns";

const TID = "thread-1";
const TURN = "turn-a";

function makeCtx(initial: ChatSegment[] = []) {
  let state = { segmentsByThread: { [TID]: initial } } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    get: () => state,
    set: (fn: (s: ChatState) => Partial<ChatState>) => {
      state = { ...state, ...fn(state) };
    },
  } as unknown as StreamContext;
  return { ctx, segs: (tid = TID) => state.segmentsByThread[tid] ?? [] };
}

describe("streamFailover", () => {
  it("appends one model_failover segment per distinct switch", () => {
    const { ctx, segs } = makeCtx();
    const evt = { from_model: "a", to_model: "b", reason: "rate_limited", source: "agent" };
    handleModelFailover(evt, ctx);
    handleModelFailover(evt, ctx);
    handleModelFailover({ ...evt, from_model: "b", to_model: "c" }, ctx);
    expect(segs()).toHaveLength(2);
    expect(segs()[0]).toMatchObject({
      segType: "model_failover",
      turnId: TURN,
      metadata: { fromModel: "a", toModel: "b", reason: "rate_limited", source: "agent" },
    });
    expect(failoverNoticePart(segs()[1])).toMatchObject({
      type: "model_failover",
      fromModel: "b",
      toModel: "c",
    });
  });

  it("marks the previous switch as failed when the turn switches away from its target", () => {
    const { ctx, segs } = makeCtx();
    handleModelFailover({ from_model: "a", to_model: "b", reason: "model_unavailable" }, ctx);
    expect(failoverNoticePart(segs()[0])).not.toHaveProperty("failed");
    handleModelFailover({ from_model: "b", to_model: "c", reason: "quota_exhausted" }, ctx);
    expect(segs()[0].metadata).toMatchObject({ failoverFailed: true });
    expect(failoverNoticePart(segs()[0])).toMatchObject({ failed: true });
    // 最新一条还在用，不标。
    expect(segs()[1].metadata).not.toHaveProperty("failoverFailed");
    expect(segs()[1].metadata).toMatchObject({ reason: "quota_exhausted" });
  });

  it("does not mark a switch whose target is not the new source", () => {
    const { ctx, segs } = makeCtx();
    handleModelFailover({ from_model: "a", to_model: "b", reason: "rate_limited" }, ctx);
    handleModelFailover({ from_model: "x", to_model: "y", reason: "rate_limited" }, ctx);
    expect(segs()[0].metadata).not.toHaveProperty("failoverFailed");
  });

  it("adds a single waiting segment and flips it to restored", () => {
    const { ctx, segs } = makeCtx();
    handleNetworkWait({ started_at: 1000, poll_interval: 5 }, ctx);
    handleNetworkWait({ started_at: 2000 }, ctx);
    expect(segs()).toHaveLength(1);
    expect(segs()[0].metadata).toMatchObject({
      status: "waiting",
      startedAt: 1000,
      pollIntervalSeconds: 5,
    });
    handleNetworkRestored({ waited_seconds: 12.5 }, ctx);
    expect(segs()[0].metadata).toMatchObject({ status: "restored", waitedSeconds: 12.5 });
    expect(failoverNoticePart(segs()[0])).toMatchObject({
      type: "network_wait",
      status: "restored",
      waitedSeconds: 12.5,
    });
    // 恢复后再次断网是新的一段。
    handleNetworkWait({}, ctx);
    expect(segs()).toHaveLength(2);
    expect(segs()[1].metadata).toMatchObject({ status: "waiting", pollIntervalSeconds: 5 });
  });

  it("ignores network_restored without a waiting segment", () => {
    const { ctx, segs } = makeCtx();
    handleNetworkRestored({ waited_seconds: 3 }, ctx);
    expect(segs()).toHaveLength(0);
  });

  it("routes worker frames into the subagent thread", () => {
    const { ctx, segs } = makeCtx();
    handleWorkerModelFailover(
      { worker_id: "w1", instance_thread_id: "sub-1", from_model: "a", to_model: "b" },
      ctx,
    );
    expect(segs()).toHaveLength(0);
    expect(segs("sub-1")).toHaveLength(1);
    expect(segs("sub-1")[0].segType).toBe("model_failover");
  });

  it("records the answering model on the parent worker card", () => {
    const wg: ChatSegment = {
      id: "seg-wg",
      threadId: TID,
      turnId: "turn-earlier",
      seqNo: 1,
      createdAt: 1,
      role: "assistant",
      segType: "worker_group",
      content: "",
      metadata: {
        workerGroup: {
          workers: [{ id: "w1", title: "检索", status: "running", modelKey: "a" }],
          allDone: false,
        },
      },
    };
    const { ctx, segs } = makeCtx([wg]);
    handleWorkerModelFailover(
      { worker_id: "w1", instance_thread_id: "sub-1", from_model: "a", to_model: "b" },
      ctx,
    );
    const group = segs()[0].metadata?.workerGroup as WorkerGroupData;
    expect(group.workers[0]).toMatchObject({ modelKey: "a", respondedModelKey: "b" });
  });

  it("drops worker frames without worker_id", () => {
    const { ctx, segs } = makeCtx();
    handleWorkerModelFailover({ from_model: "a", to_model: "b" }, ctx);
    expect(segs()).toHaveLength(0);
  });
});

function placeholder(): ChatSegment {
  return {
    id: "seg-final",
    threadId: TID,
    turnId: TURN,
    seqNo: 1,
    createdAt: 1,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    metadata: { modelKey: "a" },
  };
}

function answer(segments: ChatSegment[]): ChatSegment[] {
  return segments.map((seg) =>
    seg.segType === "assistant_final" ? { ...seg, content: "回复正文" } : seg,
  );
}

function labelOf(segments: ChatSegment[]): string {
  const turn = buildRenderTurns(segments).find((item) => item.role === "assistant");
  return turn ? turnLabelModelKey(turn) : "";
}

describe("reply model label after failover", () => {
  it("switches to the responding model while streaming and keeps modelKey", () => {
    const { ctx, segs } = makeCtx([placeholder()]);
    const before = segs();
    const beforeTurns = buildRenderTurns(before);
    handleModelFailover({ from_model: "a", to_model: "b", reason: "model_unavailable" }, ctx);
    handleModelFailover({ from_model: "b", to_model: "c", reason: "rate_limited" }, ctx);
    expect(segs()[1].metadata).toMatchObject({ respondedModelKey: "b" });
    const [turn] = buildRenderTurnsIncremental(before, beforeTurns, segs());
    expect(turn.modelKey).toBe("a");
    expect(turn.respondedModelKey).toBe("c");
    expect(turnLabelModelKey(turn)).toBe("c");
  });

  it("records switch-back and a later switch-away again as separate notices", () => {
    const { ctx, segs } = makeCtx([placeholder()]);
    handleModelFailover({ from_model: "a", to_model: "b", reason: "rate_limited" }, ctx);
    handleModelFailover({ from_model: "b", to_model: "a", reason: "primary_restored" }, ctx);
    expect(labelOf(answer(segs()))).toBe("a");
    // 切回主模型不算上一次的目标失败。
    expect(segs().find((seg) => seg.segType === "model_failover")?.metadata).not.toHaveProperty(
      "failoverFailed",
    );
    handleModelFailover({ from_model: "a", to_model: "b", reason: "rate_limited" }, ctx);
    handleModelFailover({ from_model: "a", to_model: "b", reason: "rate_limited" }, ctx);
    const notices = segs().filter((seg) => seg.segType === "model_failover");
    expect(notices.map((seg) => seg.metadata?.reason)).toEqual([
      "rate_limited",
      "primary_restored",
      "rate_limited",
    ]);
    expect(labelOf(answer(segs()))).toBe("b");
  });

  it("adds one output_limit notice after the answer text", () => {
    const { ctx, segs } = makeCtx([placeholder()]);
    handleOutputLimitReached({}, ctx);
    handleOutputLimitReached({}, ctx);
    expect(segs().filter((seg) => seg.segType === "output_limit")).toHaveLength(1);
    const turn = buildRenderTurns(answer(segs())).find((item) => item.role === "assistant");
    const types = turn?.parts.map((part) => part.type) ?? [];
    expect(types).toContain("output_limit");
    expect(types.indexOf("output_limit")).toBeGreaterThan(types.indexOf("output"));
  });

  it("restores the responding model when replaying persisted history", () => {
    const { ctx, segs } = makeCtx([placeholder()]);
    handleModelFailover({ from_model: "a", to_model: "b", reason: "model_unavailable" }, ctx);
    const reloaded = JSON.parse(JSON.stringify(answer(segs()))) as ChatSegment[];
    expect(labelOf(reloaded)).toBe("b");
  });

  it("falls back to toModel for notice segments saved before respondedModelKey existed", () => {
    const legacy: ChatSegment = {
      ...placeholder(),
      id: "seg-notice",
      seqNo: 2,
      segType: "model_failover",
      metadata: { fromModel: "a", toModel: "b", reason: "rate_limited", source: "agent" },
    };
    expect(labelOf(answer([placeholder(), legacy]))).toBe("b");
  });

  it("shows the selected model when no failover happened", () => {
    expect(labelOf(answer([placeholder()]))).toBe("a");
  });
});

describe("failoverNoticePart", () => {
  it("returns null for other segment types", () => {
    expect(
      failoverNoticePart({ segType: "thinking", seqNo: 1, metadata: {} } as unknown as ChatSegment),
    ).toBeNull();
  });
});
