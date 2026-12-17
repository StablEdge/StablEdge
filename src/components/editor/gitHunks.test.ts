import { describe, it, expect } from "vitest";
import {
  computeHunks,
  applyHunk,
  revertHunk,
  hunkStats,
  splitKeepEol,
  hunkCurrentLines,
  hunkBaselineLines,
} from "./gitHunks";

describe("splitKeepEol", () => {
  it("keeps per-line terminators and trailing empty segment", () => {
    expect(splitKeepEol("a\nb\n")).toEqual(["a\n", "b\n", ""]);
    expect(splitKeepEol("a\nb")).toEqual(["a\n", "b"]);
    expect(splitKeepEol("a\r\nb\r\n")).toEqual(["a\r\n", "b\r\n", ""]);
  });

  it("has the same length as normalized split for the same text", () => {
    const t = "a\r\nb\nc";
    expect(splitKeepEol(t).length).toBe(t.replace(/\r\n?/g, "\n").split("\n").length);
  });
});

describe("computeHunks", () => {
  it("returns no hunks for identical content", () => {
    expect(computeHunks("a\nb\nc", "a\nb\nc")).toEqual([]);
  });

  it("groups a single in-place change into one hunk", () => {
    const hunks = computeHunks("a\nb\nc", "a\nB\nc");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ baseStart: 1, baseCount: 1, curStart: 1, curCount: 1 });
    expect(hunks[0].hasDeletion).toBe(false);
  });

  it("marks a net deletion replacement hunk as hasDeletion", () => {
    const hunks = computeHunks("a\nX\nY\nZ\nb", "a\nW\nb");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ baseStart: 1, baseCount: 3, curStart: 1, curCount: 1 });
    expect(hunks[0].hasDeletion).toBe(true);
  });

  it("captures a pure deletion hunk (curCount 0)", () => {
    const hunks = computeHunks("a\nb\nc", "a\nc");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ baseStart: 1, baseCount: 1, curStart: 1, curCount: 0 });
    expect(hunks[0].hasDeletion).toBe(true);
  });

  it("captures a pure addition hunk (baseCount 0)", () => {
    const hunks = computeHunks("a\nc", "a\nb\nc");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ baseStart: 1, baseCount: 0, curStart: 1, curCount: 1 });
    expect(hunks[0].hasDeletion).toBe(false);
  });

  it("splits two separate changes into two hunks", () => {
    const hunks = computeHunks("a\nb\nc\nd\ne", "A\nb\nc\nD\ne");
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toMatchObject({ baseStart: 0, curStart: 0 });
    expect(hunks[1]).toMatchObject({ baseStart: 3, curStart: 3 });
  });

  it("treats every line as added for an empty baseline (new file)", () => {
    const hunks = computeHunks("", "x\ny\nz");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ baseStart: 0, curStart: 0, curCount: 3 });
  });
});

describe("applyHunk", () => {
  it("applies one of two hunks, leaving the other as baseline", () => {
    const baseline = "a\nb\nc\nd\ne";
    const current = "A\nb\nc\nD\ne";
    const hunks = computeHunks(baseline, current);
    // 确认第一个 hunk：结果 = 基线但第一处改动落实，第二处仍为基线。
    expect(applyHunk(baseline, current, hunks[0])).toBe("A\nb\nc\nd\ne");
    // 确认第二个 hunk：结果 = 基线但第二处落实，第一处仍为基线。
    expect(applyHunk(baseline, current, hunks[1])).toBe("a\nb\nc\nD\ne");
  });

  it("preserves CRLF line endings when applying a hunk", () => {
    const baseline = "a\r\nb\r\nc\r\n";
    const current = "a\r\nB\r\nc\r\n";
    const hunks = computeHunks(baseline, current);
    expect(hunks).toHaveLength(1);
    expect(applyHunk(baseline, current, hunks[0])).toBe("a\r\nB\r\nc\r\n");
  });

  it("appends new trailing lines without corrupting prior newlines", () => {
    const baseline = "a\n";
    const current = "a\nb\n";
    const hunks = computeHunks(baseline, current);
    expect(applyHunk(baseline, current, hunks[0])).toBe("a\nb\n");
  });
});

describe("hunk line extraction", () => {
  it("extracts current and baseline lines for a replacement", () => {
    const baseline = "a\nold\nc";
    const current = "a\nnew\nc";
    const h = computeHunks(baseline, current)[0];
    expect(hunkCurrentLines(current, h)).toEqual(["new"]);
    expect(hunkBaselineLines(baseline, h)).toEqual(["old"]);
  });
});

describe("revertHunk", () => {
  it("reverts only the target hunk, keeping the other change", () => {
    const baseline = "a\nb\nc\nd\ne";
    const current = "A\nb\nc\nD\ne";
    const hunks = computeHunks(baseline, current);
    // 取消第一个 hunk：第一处还原为基线，第二处改动保留。
    expect(revertHunk(baseline, current, hunks[0])).toBe("a\nb\nc\nD\ne");
    // 取消第二个 hunk：第二处还原为基线，第一处改动保留。
    expect(revertHunk(baseline, current, hunks[1])).toBe("A\nb\nc\nd\ne");
  });

  it("reverts a net-deletion replacement back to all baseline lines", () => {
    const baseline = "a\nX\nY\nZ\nb";
    const current = "a\nW\nb";
    const h = computeHunks(baseline, current)[0];
    expect(revertHunk(baseline, current, h)).toBe(baseline);
  });

  it("reverts a pure addition by removing the added lines", () => {
    const baseline = "a\nc";
    const current = "a\nb\nc";
    const h = computeHunks(baseline, current)[0];
    expect(revertHunk(baseline, current, h)).toBe("a\nc");
  });

  it("reverts a pure deletion by re-inserting the baseline line", () => {
    const baseline = "a\nb\nc";
    const current = "a\nc";
    const h = computeHunks(baseline, current)[0];
    expect(revertHunk(baseline, current, h)).toBe("a\nb\nc");
  });

  it("preserves CRLF line endings when reverting one of two hunks", () => {
    const baseline = "a\r\nb\r\nc\r\nd\r\ne\r\n";
    const current = "A\r\nb\r\nc\r\nD\r\ne\r\n";
    const hunks = computeHunks(baseline, current);
    expect(revertHunk(baseline, current, hunks[0])).toBe("a\r\nb\r\nc\r\nD\r\ne\r\n");
  });

  it("reverting every hunk one-by-one returns to baseline", () => {
    const baseline = "a\nb\nc\nd\ne";
    const current = "A\nb\nc\nD\ne";
    // 每次取第一块取消并对当前结果重算（偏移随之失效，故逐轮重算），最终回到基线。
    let acc = current;
    let guard = 0;
    for (
      let hunks = computeHunks(baseline, acc);
      hunks.length > 0;
      hunks = computeHunks(baseline, acc)
    ) {
      acc = revertHunk(baseline, acc, hunks[0]);
      if (++guard > 10) throw new Error("revert loop did not converge");
    }
    expect(acc).toBe(baseline);
  });
});

describe("hunkStats", () => {
  it("reports added/removed line counts for a replacement", () => {
    const h = computeHunks("a\nX\nY\nb", "a\nW\nb")[0];
    expect(hunkStats(h)).toEqual({ added: 1, removed: 2 });
  });

  it("reports removed 0 for a pure addition", () => {
    const h = computeHunks("a\nc", "a\nb\nc")[0];
    expect(hunkStats(h)).toEqual({ added: 1, removed: 0 });
  });

  it("reports added 0 for a pure deletion", () => {
    const h = computeHunks("a\nb\nc", "a\nc")[0];
    expect(hunkStats(h)).toEqual({ added: 0, removed: 1 });
  });
});
