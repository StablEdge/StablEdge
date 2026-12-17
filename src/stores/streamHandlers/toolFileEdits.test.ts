import { describe, expect, it } from "vitest";
import {
  isFileEditTool,
  parseFileEdit,
  extractEditedPath,
  fileEditDiffSides,
  fileEditStats,
  firstEditLine,
  parseEditLineRanges,
  FILE_CREATE_TOOL,
  FILE_EDIT_SEPARATOR,
  FILE_MODIFY_TOOL,
  TEXT_FILE_TOOL,
  type FileEditInfo,
} from "./toolFileEdits";

describe("isFileEditTool", () => {
  it("recognizes file_create and file_modify only", () => {
    expect(isFileEditTool(FILE_CREATE_TOOL)).toBe(true);
    expect(isFileEditTool(FILE_MODIFY_TOOL)).toBe(true);
    expect(isFileEditTool("shell_execute")).toBe(false);
    expect(isFileEditTool("")).toBe(false);
  });

  it("recognizes only write actions of the consolidated text_file tool", () => {
    expect(isFileEditTool(TEXT_FILE_TOOL, { action: "create" })).toBe(true);
    expect(isFileEditTool(TEXT_FILE_TOOL, '{"action":"modify"}')).toBe(true);
    expect(isFileEditTool(TEXT_FILE_TOOL, { action: "read" })).toBe(false);
  });
});

describe("parseFileEdit", () => {
  it("parses a file_create JSON string with content", () => {
    const info = parseFileEdit(
      FILE_CREATE_TOOL,
      JSON.stringify({ path: "src/a.ts", content: "a\nb" }),
    );
    expect(info).toEqual({
      toolName: FILE_CREATE_TOOL,
      path: "src/a.ts",
      content: "a\nb",
      edits: [],
    });
  });

  it("parses a file_modify object input with old/new text as one edit", () => {
    const info = parseFileEdit(FILE_MODIFY_TOOL, {
      path: "C:/ws/a.ts",
      old_text: "x",
      new_text: "y",
    });
    expect(info?.path).toBe("C:/ws/a.ts");
    expect(info?.edits).toEqual([{ oldText: "x", newText: "y" }]);
  });

  it("parses multi-edit modify input in order", () => {
    const info = parseFileEdit(TEXT_FILE_TOOL, {
      action: "modify",
      path: "a.ts",
      edits: [
        { old_text: "a", new_text: "A" },
        { old_text: "b", new_text: "" },
      ],
    });
    expect(info?.edits).toEqual([
      { oldText: "a", newText: "A" },
      { oldText: "b", newText: "" },
    ]);
  });

  it("parses consolidated text_file edits into the existing card contract", () => {
    const info = parseFileEdit(TEXT_FILE_TOOL, {
      action: "modify",
      path: "src/a.ts",
      old_text: "x",
      new_text: "y",
    });
    expect(info?.toolName).toBe(FILE_MODIFY_TOOL);
    expect(info?.path).toBe("src/a.ts");
  });

  it("falls back across path key aliases (file / file_path)", () => {
    expect(parseFileEdit(FILE_MODIFY_TOOL, { file: "a.ts" })?.path).toBe("a.ts");
    expect(parseFileEdit(FILE_MODIFY_TOOL, { file_path: "b.ts" })?.path).toBe("b.ts");
  });

  it("returns null when path is missing", () => {
    expect(parseFileEdit(FILE_CREATE_TOOL, { content: "x" })).toBeNull();
  });

  it("returns null for non file-edit tools", () => {
    expect(parseFileEdit("shell_execute", { path: "a.ts" })).toBeNull();
  });

  it("returns null for malformed / partial JSON (streaming args not yet complete)", () => {
    expect(parseFileEdit(FILE_CREATE_TOOL, '{"path": "a.ts"')).toBeNull();
    expect(parseFileEdit(FILE_CREATE_TOOL, "")).toBeNull();
  });
});

describe("extractEditedPath", () => {
  it("returns the path or null", () => {
    expect(extractEditedPath(FILE_MODIFY_TOOL, { path: "a.ts" })).toBe("a.ts");
    expect(extractEditedPath(FILE_MODIFY_TOOL, {})).toBeNull();
  });
});

const info = (over: Partial<FileEditInfo>): FileEditInfo => ({
  toolName: FILE_MODIFY_TOOL,
  path: "a.ts",
  content: null,
  edits: [],
  ...over,
});

describe("fileEditDiffSides", () => {
  it("separates multiple edits with the same line on both sides", () => {
    const sides = fileEditDiffSides(
      info({
        edits: [
          { oldText: "a", newText: "A" },
          { oldText: "b\nc", newText: "B" },
        ],
      }),
    );
    expect(sides).toEqual({
      original: `a\n${FILE_EDIT_SEPARATOR}\nb\nc`,
      modified: `A\n${FILE_EDIT_SEPARATOR}\nB`,
    });
  });

  it("returns null while modify args have not streamed in", () => {
    expect(fileEditDiffSides(info({}))).toBeNull();
  });
});

describe("parseEditLineRanges", () => {
  it("parses single, multiple and create ranges", () => {
    expect(parseEditLineRanges("Modified a.ts (lines 12-18)")).toEqual([{ start: 12, end: 18 }]);
    expect(parseEditLineRanges("Modified a.ts (lines 3-4, 20-22)")).toEqual([
      { start: 3, end: 4 },
      { start: 20, end: 22 },
    ]);
    expect(parseEditLineRanges("Created a.ts (40 bytes, lines 1-3)")).toEqual([
      { start: 1, end: 3 },
    ]);
  });

  it("returns empty for legacy or failed output", () => {
    expect(parseEditLineRanges("Modified a.ts")).toEqual([]);
    expect(parseEditLineRanges(undefined)).toEqual([]);
  });
});

describe("fileEditStats", () => {
  it("counts all lines as added for file_create (removed 0)", () => {
    expect(fileEditStats(info({ toolName: FILE_CREATE_TOOL, content: "a\nb\nc" }))).toEqual({
      added: 3,
      removed: 0,
    });
  });

  it("counts empty file_create content as zero", () => {
    expect(fileEditStats(info({ toolName: FILE_CREATE_TOOL, content: "" }))).toEqual({
      added: 0,
      removed: 0,
    });
  });

  it("uses old/new line counts for file_modify", () => {
    expect(fileEditStats(info({ edits: [{ oldText: "x\ny", newText: "X" }] }))).toEqual({
      added: 1,
      removed: 2,
    });
  });

  it("sums line counts across multiple edits", () => {
    expect(
      fileEditStats(
        info({
          edits: [
            { oldText: "x\ny", newText: "X" },
            { oldText: "z", newText: "Z1\nZ2" },
          ],
        }),
      ),
    ).toEqual({ added: 3, removed: 3 });
  });

  it("handles CRLF line endings consistently", () => {
    expect(fileEditStats(info({ edits: [{ oldText: "x\r\ny\r\nz", newText: "X\r\nY" }] }))).toEqual(
      {
        added: 2,
        removed: 3,
      },
    );
  });
});

describe("firstEditLine", () => {
  const edit = (newText: string, oldText = "") => info({ edits: [{ oldText, newText }] });

  it("always returns line 1 for file_create", () => {
    expect(firstEditLine("a\nb\nc", info({ toolName: FILE_CREATE_TOOL, content: "x" }))).toBe(1);
  });

  it("locates the new text's first non-empty line within content", () => {
    const content = "line1\nline2\nfoo bar\nline4";
    expect(firstEditLine(content, edit("foo bar\nrest"))).toBe(3);
  });

  it("ignores leading blank lines and matches by trimmed content", () => {
    const content = "alpha\n  target  \nbeta";
    expect(firstEditLine(content, edit("\n\n  target  "))).toBe(2);
  });

  it("falls back to oldText when newText is empty", () => {
    const content = "one\ntwo\nthree";
    expect(firstEditLine(content, edit("", "two"))).toBe(2);
  });

  it("returns line 1 when no match is found", () => {
    expect(firstEditLine("a\nb", edit("zzz"))).toBe(1);
  });

  it("returns line 1 when there is no usable needle", () => {
    expect(firstEditLine("a\nb", edit("   \n  "))).toBe(1);
  });
});
