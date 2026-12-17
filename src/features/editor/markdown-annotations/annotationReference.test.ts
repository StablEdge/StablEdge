import { describe, expect, it } from "vitest";
import { joinAnnotations, type MarkdownAnnotation } from "./annotationFormat";
import {
  buildAnnotationReference,
  parseAnnotationMarker,
  serializeAnnotationMarker,
  type LineSpan,
} from "./annotationReference";

function note(id: string, replies: MarkdownAnnotation["replies"] = []): MarkdownAnnotation {
  return {
    id,
    color: "yellow",
    quote: "x",
    prefix: "",
    suffix: "",
    note: `note ${id}`,
    createdAt: "",
    replies,
  };
}

const BODY = "# T\n\nline 3\nline 4\n";
const ANSWERED = note("a-2", [{ id: "r-1", role: "agent", text: "ok", createdAt: "" }]);
const FOLLOWED = note("a-3", [
  { id: "r-2", role: "agent", text: "ok", createdAt: "" },
  { id: "u-1", role: "user", text: "and?", createdAt: "" },
]);
const CONTENT = joinAnnotations(BODY, [note("a-1"), ANSWERED, FOLLOWED]);
// 1-4 正文，5 空行，6 块开头，7 a-1，8-9 a-2，10-12 a-3，13 结尾。

describe("buildAnnotationReference", () => {
  it("locates each thread, its pending line and the block by file line numbers", () => {
    const targets = new Map<string, LineSpan | null>([
      ["a-1", [3, 3]],
      ["a-3", null],
    ]);
    const ref = buildAnnotationReference(CONTENT, "D:/doc.md", ["a-1", "a-2", "a-3"], targets);
    expect(ref).toEqual({
      file: "D:/doc.md",
      blockLines: [6, 13],
      threads: [
        { id: "a-1", lines: [7, 7], askLine: 7, targetLines: [3, 3] },
        { id: "a-2", lines: [8, 9], askLine: null, targetLines: null },
        { id: "a-3", lines: [10, 12], askLine: 12, targetLines: null },
      ],
    });
  });

  it("counts CRLF files the same way", () => {
    const crlf = joinAnnotations(BODY.replace(/\n/g, "\r\n"), [note("a-1")]);
    const ref = buildAnnotationReference(crlf, "f.md", ["a-1"], new Map());
    expect(ref?.threads[0].lines).toEqual([7, 7]);
  });

  it("returns null without a block, a path, or any matching id", () => {
    expect(buildAnnotationReference(BODY, "f.md", ["a-1"], new Map())).toBeNull();
    expect(buildAnnotationReference(CONTENT, "", ["a-1"], new Map())).toBeNull();
    expect(buildAnnotationReference(CONTENT, "f.md", ["missing"], new Map())).toBeNull();
  });
});

describe("annotation marker", () => {
  it("round-trips without any `>` inside the marker body", () => {
    const ref = buildAnnotationReference(CONTENT, "D:/a>b/doc.md", ["a-3"], new Map());
    expect(ref).not.toBeNull();
    const marker = serializeAnnotationMarker(ref!);
    expect(marker.startsWith("<annotations:{")).toBe(true);
    expect(marker.slice(0, -1)).not.toContain(">");
    expect(marker).toContain('"format":2');
    expect(marker).toContain('"ask_line":12');
    expect(marker).not.toContain("note a-3");
    expect(parseAnnotationMarker(marker)).toEqual(ref);
  });

  it("rejects foreign or broken markers", () => {
    expect(parseAnnotationMarker("<terminal:{}>")).toBeNull();
    expect(parseAnnotationMarker("<annotations:{not json}>")).toBeNull();
    expect(
      parseAnnotationMarker('<annotations:{"file":"f","block_lines":[1,2],"threads":[]}>'),
    ).toBeNull();
  });
});
