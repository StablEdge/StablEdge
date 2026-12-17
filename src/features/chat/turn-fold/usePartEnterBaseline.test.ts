// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PART_ENTER_BURST_MAX } from "./constants";
import { NO_PART_ENTER, usePartEnterBaseline } from "./usePartEnterBaseline";

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

describe("usePartEnterBaseline", () => {
  it("挂载时已有的段都不淡入", () => {
    const { result } = renderHook(() => usePartEnterBaseline(range(1, 120), true));
    expect(result.current).toBe(120);
  });

  it("挂载后新到一段时只让新段淡入", () => {
    const { result, rerender } = renderHook(({ seqNos }) => usePartEnterBaseline(seqNos, true), {
      initialProps: { seqNos: range(1, 5) },
    });
    rerender({ seqNos: range(1, 6) });
    expect(result.current).toBe(5);
    // 同一批没有新段时基线不变，正在淡入的段不会被打断。
    rerender({ seqNos: range(1, 6) });
    expect(result.current).toBe(5);
  });

  it("一次涌进太多段时都不淡入", () => {
    const { result, rerender } = renderHook(({ seqNos }) => usePartEnterBaseline(seqNos, true), {
      initialProps: { seqNos: range(1, 5) },
    });
    const last = 5 + PART_ENTER_BURST_MAX + 1;
    rerender({ seqNos: range(1, last) });
    expect(result.current).toBe(last);
  });

  it("非流式轮不淡入", () => {
    const { result } = renderHook(() => usePartEnterBaseline(range(1, 3), false));
    expect(result.current).toBe(NO_PART_ENTER);
  });

  it("空轮挂载后第一段淡入", () => {
    const { result, rerender } = renderHook(({ seqNos }) => usePartEnterBaseline(seqNos, true), {
      initialProps: { seqNos: [] as number[] },
    });
    rerender({ seqNos: [0] });
    expect(result.current).toBe(-1);
  });
});
