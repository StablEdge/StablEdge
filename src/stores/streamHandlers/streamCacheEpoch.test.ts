import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";
import { handleCacheEpoch } from "./streamMisc";

const { invokeCmd } = vi.hoisted(() => ({
  invokeCmd: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../platform/invoke", () => ({ invokeCmd }));

function createCtx(
  initialEpoch = 1,
  pendingBoundary?: ChatState["pendingModeBoundaryByThread"][string],
) {
  const state = {
    threads: [
      {
        id: "thread-1",
        title: "test",
        createdAt: 1,
        updatedAt: 1,
        cacheEpoch: initialEpoch,
      },
    ],
    pendingModeBoundaryByThread: pendingBoundary ? { "thread-1": pendingBoundary } : {},
  } as Partial<ChatState> as ChatState;
  const ctx: StreamContext = {
    threadId: "thread-1",
    streamId: "stream-1",
    assistantTurnId: "turn-1",
    get: () => state,
    set: (updater) => {
      const partial = typeof updater === "function" ? updater(state) : updater;
      Object.assign(state, partial);
    },
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

describe("handleCacheEpoch", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(undefined);
  });

  it("adopts a newer epoch already persisted by Host", () => {
    const { state, ctx } = createCtx(2);
    handleCacheEpoch(
      {
        cache_epoch: 5,
        context_meta: {
          structure_fingerprint: "sha256:structure",
          scope_fingerprint: "sha256:scope",
        },
        persisted_before_llm: true,
      },
      ctx,
    );
    expect(state.threads[0].cacheEpoch).toBe(5);
    expect(state.threads[0].structureFingerprint).toBe("sha256:structure");
    expect(state.threads[0].scopeFingerprint).toBe("sha256:scope");
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("adopts a Host-persisted structure baseline when the epoch is unchanged", () => {
    invokeCmd.mockClear();
    const { state, ctx } = createCtx(5);
    handleCacheEpoch(
      {
        cache_epoch: 5,
        context_meta: { structure_fingerprint: "sha256:new" },
        persisted_before_llm: true,
      },
      ctx,
    );
    expect(state.threads[0].cacheEpoch).toBe(5);
    expect(state.threads[0].structureFingerprint).toBe("sha256:new");
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("never moves an epoch backwards", () => {
    invokeCmd.mockClear();
    const { state, ctx } = createCtx(5);
    handleCacheEpoch({ cache_epoch: 3, persisted_before_llm: true }, ctx);
    expect(state.threads[0].cacheEpoch).toBe(5);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("ignores invalid epochs", () => {
    invokeCmd.mockClear();
    const { state, ctx } = createCtx(2);
    handleCacheEpoch({ cache_epoch: 0 }, ctx);
    expect(state.threads[0].cacheEpoch).toBe(2);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("匹配 stream 的 Host 已持久化事件立即消费且不重复写 Host", () => {
    const { state, ctx } = createCtx(4, {
      modeSignature: "chat",
      usageSegmentId: "usage-1",
      baseCacheEpoch: 4,
      fromMode: "agent",
      toMode: "chat",
      requestStreamId: "stream-1",
    });

    handleCacheEpoch(
      {
        cache_epoch: 5,
        context_meta: { structure_fingerprint: "sha256:new-mode" },
        persisted_before_llm: true,
      },
      ctx,
    );
    handleCacheEpoch(
      {
        cache_epoch: 5,
        context_meta: { structure_fingerprint: "sha256:new-mode" },
        persisted_before_llm: true,
      },
      ctx,
    );

    expect(state.pendingModeBoundaryByThread["thread-1"]).toBeUndefined();
    expect(state.threads[0].cacheEpoch).toBe(5);
    expect(state.threads[0].structureFingerprint).toBe("sha256:new-mode");
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("未声明 Host 预持久化的乐观事件不能推进 epoch", () => {
    const { state, ctx } = createCtx(4, {
      modeSignature: "plan",
      usageSegmentId: "usage-2",
      baseCacheEpoch: 4,
      fromMode: "agent",
      toMode: "plan",
      requestStreamId: "stream-1",
    });

    handleCacheEpoch({ cache_epoch: 5 }, ctx);

    expect(state.threads[0].cacheEpoch).toBe(4);
    expect(state.pendingModeBoundaryByThread["thread-1"]).toMatchObject({
      usageSegmentId: "usage-2",
      baseCacheEpoch: 4,
    });
  });

  it("迟到的其它 stream 事件不能推进或消费当前模式边界", () => {
    const { state, ctx } = createCtx(4, {
      modeSignature: "chat",
      usageSegmentId: "usage-current",
      baseCacheEpoch: 4,
      fromMode: "agent",
      toMode: "chat",
      requestStreamId: "stream-current",
    });
    ctx.streamId = "stream-old";

    handleCacheEpoch({ cache_epoch: 5 }, ctx);

    expect(state.threads[0].cacheEpoch).toBe(4);
    expect(state.pendingModeBoundaryByThread["thread-1"]).toMatchObject({
      usageSegmentId: "usage-current",
      requestStreamId: "stream-current",
    });
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
