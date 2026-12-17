import { describe, expect, it } from "vitest";
import { extractJsonString } from "../../../components/Chat/chatCards/ToolCallCards";
import {
  buildSearchSummary,
  displayScopePath,
  hitCountText,
  parseSearchHits,
  searchDetailText,
} from "./searchSummary";
import { compactGroupKey, countFileExplore, FILE_EXPLORE_GROUP_KEY } from "./exploreGroup";

const WIN_ROOT = "C:\\Users\\me\\repo";
const summarize = (input: object, root?: string | null) =>
  buildSearchSummary(JSON.stringify(input), extractJsonString, root);

describe("displayScopePath", () => {
  it("makes paths inside the workspace relative (case-insensitive drive paths)", () => {
    expect(displayScopePath("c:\\users\\me\\repo\\src\\tools", WIN_ROOT)).toBe("src/tools");
    expect(displayScopePath("/home/me/repo/src/a.ts", "/home/me/repo")).toBe("src/a.ts");
  });

  it("keeps only the last two segments outside the workspace", () => {
    const outside = "C:\\Users\\me\\other\\src\\tools\\definitions.ts";
    expect(displayScopePath(outside, WIN_ROOT)).toBe("tools/definitions.ts");
    expect(displayScopePath(outside, null)).toBe("tools/definitions.ts");
  });

  it("does not treat a sibling with a shared prefix as inside", () => {
    expect(displayScopePath("C:\\Users\\me\\repo-extra\\x\\y.ts", WIN_ROOT)).toBe("x/y.ts");
  });

  it("hides the workspace root itself and '.'", () => {
    expect(displayScopePath(".", WIN_ROOT)).toBe("");
    expect(displayScopePath(`${WIN_ROOT}\\`, WIN_ROOT)).toBe("");
  });

  it("keeps relative paths, unifying separators", () => {
    expect(displayScopePath("src\\deep\\nested\\dir", WIN_ROOT)).toBe("src/deep/nested/dir");
  });
});

describe("buildSearchSummary", () => {
  it("prefers query, falls back to legacy pattern", () => {
    expect(summarize({ action: "search", query: "q", pattern: "p" }).query).toBe("q");
    expect(summarize({ pattern: "p" }).query).toBe("p");
  });

  it("marks a file-looking scope as a file target, but not in files mode", () => {
    expect(summarize({ query: "q", path: "src/a.ts" }).targetIsFile).toBe(true);
    expect(summarize({ query: "q", path: "src" }).targetIsFile).toBe(false);
    expect(summarize({ query: "q", path: "src/a.ts", mode: "files" }).targetIsFile).toBe(false);
  });

  it("joins query · scope · glob · files-only", () => {
    const summary = summarize(
      { query: "foo", path: `${WIN_ROOT}\\src`, glob: "*.ts", mode: "files" },
      WIN_ROOT,
    );
    expect(searchDetailText(summary, "仅文件名")).toBe("foo · src · *.ts · 仅文件名");
    expect(searchDetailText(summary, "仅文件名", `${WIN_ROOT}\\src`)).toBe(
      `foo · ${WIN_ROOT}\\src · *.ts · 仅文件名`,
    );
  });

  it("without path shows only the query", () => {
    expect(searchDetailText(summarize({ query: "foo" }), "x")).toBe("foo");
  });
});

describe("parseSearchHits", () => {
  it("counts content matches and distinct files, skipping separators and notices", () => {
    const output = [
      "C:\\repo\\a.ts:3:foo",
      "C:\\repo\\a.ts:9:foo bar",
      "--",
      "C:\\repo\\b.ts:1:foo",
      "[部分文件读取失败，结果可能不完整 / some files could not be read; results may be incomplete]",
    ].join("\n");
    expect(parseSearchHits(output, false)).toEqual({ matches: 3, files: 2, truncated: false });
  });

  it("flags truncation and counts files-only output", () => {
    const output = "src/a.ts\nsrc/b.ts\n... truncated more matches";
    expect(parseSearchHits(output, true)).toEqual({ matches: null, files: 2, truncated: true });
  });

  it("returns null when nothing parses", () => {
    expect(parseSearchHits("No matches found.", false)).toBeNull();
    expect(parseSearchHits("", false)).toBeNull();
    expect(parseSearchHits("Error running grep for x: boom", false)).toBeNull();
    expect(parseSearchHits(undefined, false)).toBeNull();
  });

  it("treats no-matches followed by host notices as no result in both modes", () => {
    const output = [
      "No matches found.",
      "[已跳过这些目录 / skipped directories: .git, node_modules。需要搜这些目录时把 path 指到里面 / to search one of them, point path inside it]",
    ].join("\n");
    expect(parseSearchHits(output, true)).toBeNull();
    expect(parseSearchHits(output, false)).toBeNull();
  });

  it("recognizes the truncation marker with a shown/total count", () => {
    const output = "src/a.ts\nsrc/b.ts\n... truncated more matches (2/9 lines shown)";
    expect(parseSearchHits(output, true)).toEqual({ matches: null, files: 2, truncated: true });
  });

  it("formats truncated counts as lower bounds", () => {
    expect(hitCountText(12, true)).toBe("12+");
    expect(hitCountText(12, false)).toBe("12");
  });
});

describe("exploreGroup", () => {
  const read = { toolName: "text_file", input: '{"action":"read","path":"a.ts"}' };
  const search = { toolName: "text_file", input: '{"action":"search","query":"x"}' };
  const grep = { toolName: "grep", input: '{"pattern":"x"}' };
  const officeRead = { toolName: "office", input: '{"action":"read_content","path":"a.docx"}' };
  const memory = { toolName: "memory", input: '{"action":"search","query":"x"}' };

  it("puts reads and searches under one group key, others by tool + action", () => {
    for (const call of [read, search, grep, officeRead]) {
      expect(compactGroupKey(call.toolName, call.input)).toBe(FILE_EXPLORE_GROUP_KEY);
    }
    expect(compactGroupKey(memory.toolName, memory.input)).toBe("memory:search");
  });

  it("counts distinct read files and search calls", () => {
    expect(countFileExplore([read, search, read, grep, memory, officeRead])).toEqual({
      reads: 2,
      searches: 2,
    });
  });

  it("counts the same file read twice as one, across separators and drive-letter case", () => {
    const abs = (path: string) => ({
      toolName: "text_file",
      input: JSON.stringify({ action: "read", path }),
    });
    expect(countFileExplore([read, read]).reads).toBe(1);
    expect(countFileExplore([abs("C:\\repo\\src\\a.ts"), abs("c:/repo/src/A.ts")]).reads).toBe(1);
  });
});
