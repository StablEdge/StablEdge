import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STREAMING_FADE_MS } from "./constants";
import { useStreamingReveal } from "./useStreamingReveal";

const FRAME_MS = 16;

function advanceFrames(count: number) {
  for (let i = 0; i < count; i += 1) {
    act(() => {
      vi.advanceTimersByTime(FRAME_MS);
    });
  }
}

describe("useStreamingReveal", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("历史消息挂载时直接显示全文，不重播", () => {
    const { result } = renderHook(() => useStreamingReveal("已完成的回答", false));
    expect(result.current).toEqual({ text: "已完成的回答", revealing: false });
  });

  it("流式时逐帧放出，而不是整批出现", () => {
    const content = "这是一段没有空行的流式文字，用来检查逐帧放出。";
    const { result } = renderHook(() => useStreamingReveal(content, true));
    expect(result.current.text).toBe("");

    const lengths: number[] = [];
    for (let i = 0; i < 40 && result.current.text.length < content.length; i += 1) {
      advanceFrames(1);
      lengths.push(result.current.text.length);
    }
    expect(result.current.text).toBe(content);
    expect(lengths.length).toBeGreaterThan(3);
    expect(lengths[0]).toBeLessThan(content.length);
  });

  it("放到段落边界时停顿一个淡入时长再继续", () => {
    const content = "第一段\n\n第二段";
    const { result } = renderHook(() => useStreamingReveal(content, true));

    advanceFrames(10);
    expect(result.current.text).toBe("第一段\n\n");

    advanceFrames(Math.ceil(STREAMING_FADE_MS / FRAME_MS) + 10);
    expect(result.current.text).toBe(content);
  });

  it("流结束后等最后一批字淡完才结束动画", () => {
    const { result, rerender } = renderHook(
      ({ content, streaming }) => useStreamingReveal(content, streaming),
      { initialProps: { content: "回答", streaming: true } },
    );
    advanceFrames(5);
    rerender({ content: "回答", streaming: false });
    expect(result.current).toEqual({ text: "回答", revealing: true });

    act(() => {
      vi.advanceTimersByTime(STREAMING_FADE_MS);
    });
    expect(result.current.revealing).toBe(false);
  });

  it("正文撤回后从新内容开头重新放出", () => {
    const { result, rerender } = renderHook(({ content }) => useStreamingReveal(content, true), {
      initialProps: { content: "被驳回的答案" },
    });
    advanceFrames(20);
    expect(result.current.text).toBe("被驳回的答案");

    rerender({ content: "" });
    expect(result.current.text).toBe("");
    rerender({ content: "重跑后的答案" });
    expect(result.current.text.length).toBeLessThan("重跑后的答案".length);
  });
});
