import { describe, expect, it } from "vitest";
import { createSegment } from "../../../stores/renderTurnsSegments";
import { anchorPages, extendAnchor, joinAnchor, type AnchorPage } from "./anchorPages";

const key = (ord: number) => ({ seqNo: 1, createdAt: 2, ord });
const row = (ord: number) => ({
  ...createSegment("t", `turn-${ord}`, 1, "user", "user", "message"),
  createdAt: 2,
  id: `s${ord}`,
});
function page(start: number, end = start): AnchorPage {
  return {
    first: key(start),
    last: key(end),
    revision: 7,
    beforeId: `s${start - 1}`,
    afterId: `s${end + 1}`,
    segments: Array.from({ length: end - start + 1 }, (_, i) => row(start + i)),
  };
}

describe("锚点邻域的两侧续读", () => {
  it.each(["before", "after"] as const)("超大单行窗口连续向 %s 翻两次仍按 ord 推进", (side) => {
    const direction = side === "before" ? -1 : 1;
    let state = anchorPages([page(5)]);
    for (let step = 1; step <= 4; step++) {
      const ord = 5 + direction * step;
      expect(state[side]).toBe(`s${ord}`);
      const big = page(ord);
      big.segments[0].content = "x".repeat(512 * 1024 + 1);
      const next = extendAnchor(state, side, big);
      if (typeof next === "string") throw new Error(next);
      state = next;
      expect(state.rows.length).toBeLessThanOrEqual(3);
      expect(state.rows[side === "before" ? 0 : state.rows.length - 1].id).toBe(`s${ord}`);
    }
    expect(state.rows.map((s) => s.id)).toEqual(
      direction < 0 ? ["s1", "s2", "s3"] : ["s7", "s8", "s9"],
    );
  });

  it("同键跨页交叠和页内重复 id 均去重，实时段覆盖持久化副本", () => {
    const initial = anchorPages([page(3, 5)]);
    const next = page(4, 8);
    next.segments.push(row(7));
    const merged = extendAnchor(initial, "after", next);
    if (typeof merged === "string") throw new Error(merged);
    const prior = extendAnchor(merged, "before", page(1, 4));
    if (typeof prior === "string") throw new Error(prior);
    const live = { ...row(8), content: "live" };
    const rows = joinAnchor(prior.rows, [row(8), row(9)], [live]);
    expect(rows.map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9"]);
    expect(rows[7]).toBe(live);
  });

  it("不跨快照合并，不接受相同游标或越过紧邻段的跳页", () => {
    const initial = anchorPages([page(3, 5)]);
    expect(extendAnchor(initial, "after", { ...page(6), revision: 8 })).toBe("changed");
    expect(extendAnchor(initial, "before", page(3, 5))).toBe("stalled");
    expect(extendAnchor(initial, "after", page(7, 9))).toBe("stalled");
    expect(extendAnchor(initial, "after", { ...page(6), afterId: "s6" })).toBe("stalled");
    expect(initial.rows).toHaveLength(3);
  });
});
