/**
 * 0052 回归：宿主在发送时选定 usage 分段（模式签名变了、老对话没有分段时会另开一段），
 * 前端不知道。本对话正在跑的流带来的新分段要接管当前分段，否则面板一直停在旧模型上；
 * 已结束的旧流带来的迟到帧仍只进 lifetime。
 */
import { describe, expect, it, vi } from "vitest";
import { handleUsage } from "./streamMisc";
import type { StreamContext } from "./streamSegments";
import type { ChatState } from "../chatState";

const OLD_SCOPE = {
  contextTokens: 40000,
  contextWindow: 400000,
  modelKey: "gpt-6.1-sol",
  cumulativeTokens: 40000,
};

function activeCtx(currentSegmentId: string, streamId = "stream-live") {
  const state = {
    streamingByThread: { "thread-1": { turnId: "turn-a", streamId: "stream-live" } },
    contextUsageByThread: {
      "thread-1": {
        currentSegmentId,
        modeSignature: "agent:complex",
        currentSegment: { ...OLD_SCOPE },
        lifetime: { ...OLD_SCOPE },
      },
    },
  } as Partial<ChatState> as ChatState;
  const set = vi.fn((updater: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    Object.assign(state, typeof updater === "function" ? updater(state) : updater);
  });
  const ctx: StreamContext = {
    threadId: "thread-1",
    streamId,
    assistantTurnId: "turn-a",
    get: () => state,
    set,
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

const sonnetFrame = {
  context_tokens: 12000,
  context_window: 1000000,
  model_key: "claude-sonnet",
  call_tokens: 12000,
  role: "agent/executor",
  usage_segment_id: "usage-segment-new",
  mode_signature: "agent:complex",
};

describe("handleUsage 活跃流的分段接管（0052）", () => {
  it("宿主另开的分段由正在跑的流带来时接管，当前分段换成新模型", () => {
    const { state, ctx } = activeCtx("segment-old");
    handleUsage(sonnetFrame, ctx);
    handleUsage({ ...sonnetFrame, context_tokens: 15000, call_tokens: 3000 }, ctx);

    const usage = state.contextUsageByThread["thread-1"];
    expect(usage.currentSegmentId).toBe("usage-segment-new");
    expect(usage.currentSegment).toMatchObject({
      contextTokens: 15000,
      contextWindow: 1000000,
      modelKey: "claude-sonnet",
      cumulativeTokens: 15000,
    });
    expect(usage.lifetime.cumulativeTokens).toBe(40000 + 15000);
  });

  it("补水出来的 legacy 分段也会被活跃流接管", () => {
    const { state, ctx } = activeCtx("legacy");
    handleUsage(sonnetFrame, ctx);

    const usage = state.contextUsageByThread["thread-1"];
    expect(usage.currentSegmentId).toBe("usage-segment-new");
    expect(usage.currentSegment.modelKey).toBe("claude-sonnet");
    expect(usage.currentSegment.cumulativeTokens).toBe(12000);
  });

  it("已结束的旧流带来的不同分段仍只进 lifetime", () => {
    const { state, ctx } = activeCtx("segment-old", "stream-finished");
    handleUsage(sonnetFrame, ctx);

    const usage = state.contextUsageByThread["thread-1"];
    expect(usage.currentSegmentId).toBe("segment-old");
    expect(usage.currentSegment).toEqual(OLD_SCOPE);
    expect(usage.lifetime.cumulativeTokens).toBe(40000 + 12000);
  });
});
