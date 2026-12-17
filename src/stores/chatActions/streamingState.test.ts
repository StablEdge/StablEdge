import { describe, expect, it } from "vitest";
import type { ChatState, ThreadStreamRuntime } from "../chatState";
import {
  deriveActiveStreamMirror,
  withThreadStreaming,
  withoutThreadStreaming,
} from "./streamingState";

/** 构造仅含本测试关心字段的最小 ChatState 片段。 */
function state(
  streamingByThread: Record<string, ThreadStreamRuntime>,
  activeThreadId: string | null,
): ChatState {
  return { streamingByThread, activeThreadId } as unknown as ChatState;
}

describe("deriveActiveStreamMirror", () => {
  it("镜像激活 thread 的流态", () => {
    const map = { a: { turnId: "t-a", streamId: "s-a" } };
    expect(deriveActiveStreamMirror(map, "a")).toEqual({
      isStreaming: true,
      currentStreamingTurnId: "t-a",
    });
  });

  it("激活 thread 不在流式表 → 镜像为空", () => {
    const map = { a: { turnId: "t-a", streamId: "s-a" } };
    expect(deriveActiveStreamMirror(map, "b")).toEqual({
      isStreaming: false,
      currentStreamingTurnId: null,
    });
    expect(deriveActiveStreamMirror(map, null)).toEqual({
      isStreaming: false,
      currentStreamingTurnId: null,
    });
  });
});

describe("withThreadStreaming / withoutThreadStreaming", () => {
  it("写入非激活 thread 的流态不改变激活镜像（并行不互扰）", () => {
    const s = state({}, "a");
    const patch = withThreadStreaming(s, "b", { turnId: "t-b", streamId: "s-b" });
    expect(patch.streamingByThread).toEqual({ b: { turnId: "t-b", streamId: "s-b" } });
    // 激活仍是 a，且 a 不在流式 → 镜像为空。
    expect(patch.isStreaming).toBe(false);
    expect(patch.currentStreamingTurnId).toBeNull();
  });

  it("写入激活 thread 的流态会反映到镜像", () => {
    const s = state({}, "a");
    const patch = withThreadStreaming(s, "a", { turnId: "t-a", streamId: "s-a" });
    expect(patch.isStreaming).toBe(true);
    expect(patch.currentStreamingTurnId).toBe("t-a");
  });

  it("移除某 thread 的流态保留其它在途流", () => {
    const s = state(
      { a: { turnId: "t-a", streamId: "s-a" }, b: { turnId: "t-b", streamId: "s-b" } },
      "a",
    );
    const patch = withoutThreadStreaming(s, "a");
    expect(patch.streamingByThread).toEqual({ b: { turnId: "t-b", streamId: "s-b" } });
    // a 被移除后激活 a 不再流式。
    expect(patch.isStreaming).toBe(false);
    expect(patch.currentStreamingTurnId).toBeNull();
  });

  it("移除不存在的 thread 幂等", () => {
    const s = state({ b: { turnId: "t-b", streamId: "s-b" } }, "b");
    const patch = withoutThreadStreaming(s, "a");
    expect(patch.streamingByThread).toEqual({ b: { turnId: "t-b", streamId: "s-b" } });
    expect(patch.isStreaming).toBe(true);
    expect(patch.currentStreamingTurnId).toBe("t-b");
  });
});
