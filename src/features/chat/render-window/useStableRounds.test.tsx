import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { RenderTurn } from "../../../stores/chatStore";
import { useStableRounds } from "./useStableRounds";

function turn(turnId: string, role: "user" | "assistant"): RenderTurn {
  return { turnId, role, parts: [] } as unknown as RenderTurn;
}

describe("useStableRounds", () => {
  it("成员 turn 引用不变的轮次复用上一帧对象，变化的轮次换新", () => {
    const u1 = turn("u1", "user");
    const a1 = turn("a1", "assistant");
    const u2 = turn("u2", "user");
    const a2 = turn("a2", "assistant");
    const { result, rerender } = renderHook(({ turns }) => useStableRounds(turns), {
      initialProps: { turns: [u1, a1, u2, a2] },
    });
    const [first, second] = result.current;

    rerender({ turns: [u1, a1, u2, turn("a2", "assistant")] });
    expect(result.current[0]).toBe(first);
    expect(result.current[1]).not.toBe(second);
    expect(result.current.map((round) => round.id)).toEqual(["u1", "u2"]);
  });

  it("轮次成员数变化时不复用", () => {
    const u1 = turn("u1", "user");
    const { result, rerender } = renderHook(({ turns }) => useStableRounds(turns), {
      initialProps: { turns: [u1] },
    });
    const [first] = result.current;
    rerender({ turns: [u1, turn("a1", "assistant")] });
    expect(result.current[0]).not.toBe(first);
    expect(result.current[0].turns).toHaveLength(2);
  });
});
