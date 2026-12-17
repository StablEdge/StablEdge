import { describe, expect, it } from "vitest";
import { computeGutterMarks } from "./gitDiff";

describe("computeGutterMarks", () => {
  it("returns empty marks when content is identical", () => {
    const text = "a\nb\nc";
    expect(computeGutterMarks(text, text)).toEqual({ added: [], modified: [], deleted: [] });
  });

  it("marks a single changed line as modified (green, balanced replacement → no red)", () => {
    const marks = computeGutterMarks("a\nb\nc", "a\nB\nc");
    expect(marks.modified).toEqual([2]);
    expect(marks.added).toEqual([]);
    expect(marks.deleted).toEqual([]);
  });

  it("emits a red deleted marker for a net deletion replacement (3 old → 1 new)", () => {
    const marks = computeGutterMarks("a\nX\nY\nZ\nb", "a\nW\nb");
    // 改写行标绿，且净删除在该行补红。
    expect(marks.modified).toEqual([2]);
    expect(marks.deleted).toEqual([2]);
    expect(marks.added).toEqual([]);
  });

  it("marks inserted lines as added (green)", () => {
    const marks = computeGutterMarks("a\nc", "a\nb\nc");
    expect(marks.added).toEqual([2]);
    expect(marks.modified).toEqual([]);
    expect(marks.deleted).toEqual([]);
  });

  it("marks the line below a deletion as deleted (red)", () => {
    const marks = computeGutterMarks("a\nb\nc", "a\nc");
    // b 被删除，c 现为第 2 行，删除点落在它上方。
    expect(marks.deleted).toEqual([2]);
    expect(marks.added).toEqual([]);
    expect(marks.modified).toEqual([]);
  });

  it("marks a trailing deletion on the last line", () => {
    const marks = computeGutterMarks("a\nb\nc", "a\nb");
    expect(marks.deleted).toEqual([2]);
  });

  it("marks multiple appended lines as added", () => {
    const marks = computeGutterMarks("a", "a\nb\nc");
    expect(marks.added).toEqual([2, 3]);
  });

  it("treats a full-line replacement block as modified", () => {
    const marks = computeGutterMarks("a\nb\nc\nd", "a\nX\nY\nd");
    expect(marks.modified).toEqual([2, 3]);
    expect(marks.deleted).toEqual([]);
    expect(marks.added).toEqual([]);
  });

  it("normalizes CRLF so line endings alone are not a diff", () => {
    expect(computeGutterMarks("a\r\nb\r\nc", "a\nb\nc")).toEqual({
      added: [],
      modified: [],
      deleted: [],
    });
  });

  it("marks every line as added for an empty baseline (new untracked file → all green)", () => {
    const marks = computeGutterMarks("", "a\nb\nc");
    expect(marks.added).toEqual([1, 2, 3]);
    expect(marks.modified).toEqual([]);
    expect(marks.deleted).toEqual([]);
  });

  it("returns empty marks when both baseline and current are empty", () => {
    expect(computeGutterMarks("", "")).toEqual({ added: [], modified: [], deleted: [] });
  });

  it("skips line diff when the changed middle exceeds the cap", () => {
    const baseline = Array.from({ length: 5000 }, (_, i) => `old-${i}`).join("\n");
    const current = Array.from({ length: 5000 }, (_, i) => `new-${i}`).join("\n");
    expect(computeGutterMarks(baseline, current)).toEqual({
      added: [],
      modified: [],
      deleted: [],
    });
  });
});
