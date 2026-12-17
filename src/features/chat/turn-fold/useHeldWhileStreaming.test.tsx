import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useHeldWhileStreaming } from "./useHeldWhileStreaming";

function setup(initial: { active: boolean; streaming: boolean }) {
  return renderHook(
    ({ active, streaming }: { active: boolean; streaming: boolean }) =>
      useHeldWhileStreaming(active, streaming),
    { initialProps: initial },
  );
}

describe("useHeldWhileStreaming", () => {
  it("流式中出现过就一直保持，轮次结束才放开", () => {
    const { result, rerender } = setup({ active: true, streaming: true });
    expect(result.current).toBe(true);

    rerender({ active: false, streaming: true });
    expect(result.current).toBe(true);
    rerender({ active: false, streaming: true });
    expect(result.current).toBe(true);

    rerender({ active: false, streaming: false });
    expect(result.current).toBe(false);
  });

  it("流式中从未出现过就不打开", () => {
    const { result, rerender } = setup({ active: false, streaming: true });
    expect(result.current).toBe(false);
    rerender({ active: false, streaming: true });
    expect(result.current).toBe(false);
  });

  it("中途才出现也保持到结束", () => {
    const { result, rerender } = setup({ active: false, streaming: true });
    rerender({ active: true, streaming: true });
    rerender({ active: false, streaming: true });
    expect(result.current).toBe(true);
  });

  it("不在流式（历史 / 非轮次渲染）时照实反映，不保持", () => {
    const { result, rerender } = setup({ active: true, streaming: false });
    expect(result.current).toBe(true);
    rerender({ active: false, streaming: false });
    expect(result.current).toBe(false);
  });

  it("放开后下一轮流式重新计", () => {
    const { result, rerender } = setup({ active: true, streaming: true });
    rerender({ active: false, streaming: false });
    rerender({ active: false, streaming: true });
    expect(result.current).toBe(false);
  });
});
