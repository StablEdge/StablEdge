import { describe, expect, it, vi } from "vitest";
import { handleUsage } from "./streamMisc";
import type { StreamContext } from "./streamSegments";
import type { ChatState } from "../chatState";

function createCtx() {
  const state = { contextUsageByThread: {} } as Partial<ChatState> as ChatState;
  const set = vi.fn((updater: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    const partial = typeof updater === "function" ? updater(state) : updater;
    Object.assign(state, partial);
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

describe("handleUsage", () => {
  it("stores normalized context tokens per thread", () => {
    const { state, ctx } = createCtx();
    handleUsage(
      { context_tokens: 9650, context_window: 200000, model_key: "claude-opus-4-7" },
      ctx,
    );
    expect(state.contextUsageByThread["thread-1"].currentSegment).toEqual({
      contextTokens: 9650,
      contextWindow: 200000,
      modelKey: "claude-opus-4-7",
      cumulativeTokens: 0,
    });
  });

  it("uses the latest executor occupancy instead of a high-water mark", () => {
    const { state, ctx } = createCtx();
    handleUsage({ context_tokens: 9650, context_window: 200000, model_key: "glm-5.1" }, ctx);
    handleUsage({ context_tokens: 6200, context_window: 200000, model_key: "glm-5.1" }, ctx);

    expect(state.contextUsageByThread["thread-1"].currentSegment).toEqual({
      contextTokens: 6200,
      contextWindow: 200000,
      modelKey: "glm-5.1",
      cumulativeTokens: 0,
    });
  });

  it("lets occupancy drop after compaction without a special compacted flag", () => {
    const { state, ctx } = createCtx();
    handleUsage({ context_tokens: 9650, context_window: 200000, model_key: "glm-5.1" }, ctx);
    handleUsage(
      { context_tokens: 3200, context_window: 200000, model_key: "glm-5.1", compacted: true },
      ctx,
    );

    expect(state.contextUsageByThread["thread-1"].currentSegment).toEqual({
      contextTokens: 3200,
      contextWindow: 200000,
      modelKey: "glm-5.1",
      cumulativeTokens: 0,
    });
  });

  it("keeps the ring occupancy aligned with the latest agent role snapshot", () => {
    const { state, ctx } = createCtx();
    handleUsage(
      {
        context_tokens: 275675,
        context_window: 400000,
        model_key: "deepseek-flash",
        call_tokens: 275675,
        role: "agent",
      },
      ctx,
    );
    handleUsage(
      {
        context_tokens: 273419,
        context_window: 400000,
        model_key: "deepseek-flash",
        call_tokens: 273419,
        role: "agent",
      },
      ctx,
    );

    const usage = state.contextUsageByThread["thread-1"].currentSegment;
    expect(usage.contextTokens).toBe(273419);
    expect(usage.roleUsage?.agent?.contextTokens).toBe(273419);
    expect(usage.cumulativeTokens).toBe(275675 + 273419);
  });

  it("ignores zero/absent context tokens", () => {
    const { state, ctx } = createCtx();
    handleUsage({ context_tokens: 0, context_window: 200000 }, ctx);
    expect(state.contextUsageByThread["thread-1"]).toBeUndefined();
  });

  it("accumulates call_tokens across agent rounds", () => {
    const { state, ctx } = createCtx();
    handleUsage(
      { context_tokens: 10000, context_window: 200000, model_key: "glm-5.1", call_tokens: 10000 },
      ctx,
    );
    handleUsage(
      { context_tokens: 13000, context_window: 200000, model_key: "glm-5.1", call_tokens: 13000 },
      ctx,
    );

    expect(state.contextUsageByThread["thread-1"].currentSegment).toEqual({
      contextTokens: 13000,
      contextWindow: 200000,
      modelKey: "glm-5.1",
      cumulativeTokens: 23000,
    });
  });

  it("vision-only events add cumulative without touching occupation", () => {
    const { state, ctx } = createCtx();
    handleUsage(
      { context_tokens: 9650, context_window: 200000, model_key: "glm-5.1", call_tokens: 9650 },
      ctx,
    );
    // vision 工具调用：只带 call_tokens，不带 context_tokens / context_window
    handleUsage({ call_tokens: 2100, model_key: "vision" }, ctx);

    expect(state.contextUsageByThread["thread-1"].currentSegment).toEqual({
      contextTokens: 9650,
      contextWindow: 200000,
      modelKey: "glm-5.1",
      cumulativeTokens: 11750,
    });
  });

  it("vision-only event on a fresh thread initializes cumulative only", () => {
    const { state, ctx } = createCtx();
    handleUsage({ call_tokens: 1800, model_key: "vision" }, ctx);

    expect(state.contextUsageByThread["thread-1"].currentSegment).toEqual({
      contextTokens: 0,
      contextWindow: 0,
      modelKey: "",
      cumulativeTokens: 1800,
    });
  });

  it("rounds without provider usage add zero to cumulative", () => {
    const { state, ctx } = createCtx();
    handleUsage(
      { context_tokens: 10000, context_window: 200000, model_key: "glm-5.1", call_tokens: 10000 },
      ctx,
    );
    // 本轮 provider 未回 usage：context_tokens 是锚点+估算，call_tokens=0
    handleUsage(
      { context_tokens: 10500, context_window: 200000, model_key: "glm-5.1", call_tokens: 0 },
      ctx,
    );

    expect(state.contextUsageByThread["thread-1"].currentSegment).toEqual({
      contextTokens: 10500,
      contextWindow: 200000,
      modelKey: "glm-5.1",
      cumulativeTokens: 10000,
    });
  });

  it("tracks auxiliary roles without changing executor occupation", () => {
    const { state, ctx } = createCtx();
    handleUsage(
      {
        context_tokens: 10000,
        context_window: 200000,
        model_key: "executor",
        call_tokens: 10000,
        role: "agent/executor",
      },
      ctx,
    );
    handleUsage(
      {
        context_tokens: 1200,
        context_window: 200000,
        model_key: "reviewer",
        call_tokens: 1200,
        role: "harness_review",
      },
      ctx,
    );
    const usage = state.contextUsageByThread["thread-1"];
    expect(usage.currentSegment.contextTokens).toBe(10000);
    expect(usage.currentSegment.cumulativeTokens).toBe(11200);
    expect(usage.currentSegment.roleUsage?.harness_review).toEqual({
      contextTokens: 1200,
      cumulativeTokens: 1200,
      modelKey: "reviewer",
    });
  });

  it("switches to a new segment and keeps lifetime usage", () => {
    const { state, ctx } = createCtx();
    handleUsage(
      {
        context_tokens: 10000,
        context_window: 200000,
        model_key: "complex",
        call_tokens: 10000,
        role: "harness_review",
        usage_segment_id: "segment-complex",
        mode_signature: "agent:complex",
      },
      ctx,
    );
    state.contextUsageByThread["thread-1"] = {
      currentSegmentId: "segment-lite",
      modeSignature: "agent:lite",
      currentSegment: { contextTokens: 0, contextWindow: 0, modelKey: "", cumulativeTokens: 0 },
      lifetime: state.contextUsageByThread["thread-1"].lifetime,
    };
    handleUsage(
      {
        context_tokens: 800,
        context_window: 200000,
        model_key: "lite",
        call_tokens: 800,
        role: "agent/executor",
        usage_segment_id: "segment-lite",
        mode_signature: "agent:lite",
      },
      ctx,
    );

    const usage = state.contextUsageByThread["thread-1"];
    expect(usage.currentSegment.contextTokens).toBe(800);
    expect(usage.currentSegment.cumulativeTokens).toBe(800);
    expect(usage.currentSegment.roleUsage?.harness_review).toBeUndefined();
    expect(usage.lifetime.cumulativeTokens).toBe(10800);
    expect(usage.lifetime.roleUsage?.harness_review?.cumulativeTokens).toBe(10000);
  });

  it("late old-segment and unsegmented frames only update lifetime", () => {
    const { state, ctx } = createCtx();
    state.contextUsageByThread["thread-1"] = {
      currentSegmentId: "segment-lite",
      modeSignature: "agent:lite",
      currentSegment: {
        contextTokens: 500,
        contextWindow: 200000,
        modelKey: "lite",
        cumulativeTokens: 500,
      },
      lifetime: {
        contextTokens: 500,
        contextWindow: 200000,
        modelKey: "lite",
        cumulativeTokens: 500,
      },
    };

    handleUsage(
      {
        context_tokens: 9000,
        context_window: 200000,
        model_key: "complex",
        call_tokens: 900,
        usage_segment_id: "segment-old",
        mode_signature: "agent:complex",
      },
      ctx,
    );
    handleUsage({ call_tokens: 100, model_key: "legacy-vision" }, ctx);

    const usage = state.contextUsageByThread["thread-1"];
    expect(usage.currentSegment).toMatchObject({
      contextTokens: 500,
      cumulativeTokens: 500,
      modelKey: "lite",
    });
    expect(usage.modeSignature).toBe("agent:lite");
    expect(usage.lifetime.cumulativeTokens).toBe(1500);
  });
});
