/**
 * Task Builder 流处理改为直接从 `stores/streamHandlers/streamSegments` 取依赖
 * （断 streamHandlers 桶 → 任务图 store → Task Builder → 桶 的环）：
 * 证明拿到的仍是桶原先转出的同一批函数与类型，行为不变。
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import * as barrel from "../../../stores/streamHandlers";
import * as segments from "../../../stores/streamHandlers/streamSegments";
import { createBuilderStreamContext } from "./taskBuilderStreamContext";

describe("Task Builder 流处理依赖改取 streamSegments", () => {
  it("桶转出的函数与 streamSegments 是同一个引用", () => {
    expect(segments.appendAssistantSegment).toBe(barrel.appendAssistantSegment);
    expect(segments.createStreamLocalState).toBe(barrel.createStreamLocalState);
  });

  it("桶转出的类型与 streamSegments 是同一个", () => {
    expectTypeOf<segments.StreamContext>().toEqualTypeOf<barrel.StreamContext>();
    expectTypeOf<segments.StreamLocalState>().toEqualTypeOf<barrel.StreamLocalState>();
    expectTypeOf(createBuilderStreamContext).returns.toEqualTypeOf<barrel.StreamContext>();
  });

  it("新的本地流状态取值与桶给的一致", () => {
    expect(segments.createStreamLocalState()).toEqual(barrel.createStreamLocalState());
  });

  it("Builder 上下文仍可交给 appendAssistantSegment 追加片段", () => {
    let stored: ChatSegment[] = [];
    const ctx = createBuilderStreamContext(
      "builder-thread",
      "turn-1",
      () => stored,
      (next) => {
        stored = next;
      },
      () => undefined,
    );
    expect(ctx.threadId).toBe("builder-thread");
    segments.appendAssistantSegment(ctx, "assistant_final", "你好");
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ turnId: "turn-1", content: "你好" });
  });
});
