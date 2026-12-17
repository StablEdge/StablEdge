import { describe, expect, it } from "vitest";
import type { CodeReference } from "../../../entities/chat";
import {
  resolveReferencePath,
  resolveAbsolutePath,
  truncateSnapshot,
  formatLineRange,
  buildCodeReference,
  serializeCodeRef,
  parseCodeRef,
  serializeCodeRefMarker,
  parseCodeRefMarker,
  absolutePathFromMarker,
  CODE_REF_MAX_SNAPSHOT_CHARS,
  CODE_REF_PATH_MODE,
} from "./codeReference";

describe("resolveReferencePath", () => {
  it("returns workspace-relative path for files under the workspace root (POSIX)", () => {
    const r = resolveReferencePath("/ws/src/a.ts", "/ws");
    expect(r.pathMode).toBe(CODE_REF_PATH_MODE.WORKSPACE_RELATIVE);
    expect(r.path).toBe("src/a.ts");
    expect(r.workspaceRoot).toBe("/ws");
  });

  it("handles Windows separators and trailing slash on the root", () => {
    const r = resolveReferencePath("D:\\proj\\src\\a.ts", "D:\\proj\\");
    expect(r.pathMode).toBe(CODE_REF_PATH_MODE.WORKSPACE_RELATIVE);
    expect(r.path).toBe("src/a.ts");
  });

  it("returns absolute path when no workspace root", () => {
    const r = resolveReferencePath("/ws/src/a.ts", null);
    expect(r.pathMode).toBe(CODE_REF_PATH_MODE.ABSOLUTE);
    expect(r.path).toBe("/ws/src/a.ts");
    expect(r.workspaceRoot).toBeUndefined();
  });

  it("returns absolute path when file is outside the workspace root", () => {
    const r = resolveReferencePath("/other/a.ts", "/ws");
    expect(r.pathMode).toBe(CODE_REF_PATH_MODE.ABSOLUTE);
    expect(r.path).toBe("/other/a.ts");
  });

  it("does not treat a sibling prefix as inside (ws vs ws-extra)", () => {
    const r = resolveReferencePath("/ws-extra/a.ts", "/ws");
    expect(r.pathMode).toBe(CODE_REF_PATH_MODE.ABSOLUTE);
  });
});

describe("resolveAbsolutePath", () => {
  it("rebuilds the absolute path for a workspace-relative reference (Windows root)", () => {
    const ref: CodeReference = {
      id: "r1",
      path: "src/a.ts",
      pathMode: CODE_REF_PATH_MODE.WORKSPACE_RELATIVE,
      workspaceRoot: "D:\\proj",
      fileName: "a.ts",
      startLine: 1,
      endLine: 2,
      text: "",
      truncated: false,
    };
    expect(resolveAbsolutePath(ref)).toBe("D:\\proj\\src\\a.ts");
  });

  it("returns the path as-is for absolute references", () => {
    const ref: CodeReference = {
      id: "r2",
      path: "/ws/src/a.ts",
      pathMode: CODE_REF_PATH_MODE.ABSOLUTE,
      fileName: "a.ts",
      startLine: 1,
      endLine: 1,
      text: "",
      truncated: false,
    };
    expect(resolveAbsolutePath(ref)).toBe("/ws/src/a.ts");
  });
});

describe("truncateSnapshot / formatLineRange", () => {
  it("does not truncate text within the limit", () => {
    const { text, truncated } = truncateSnapshot("hello");
    expect(text).toBe("hello");
    expect(truncated).toBe(false);
  });

  it("truncates oversized text and flags it", () => {
    const big = "x".repeat(CODE_REF_MAX_SNAPSHOT_CHARS + 10);
    const { text, truncated } = truncateSnapshot(big);
    expect(text.length).toBe(CODE_REF_MAX_SNAPSHOT_CHARS);
    expect(truncated).toBe(true);
  });

  it("formats single vs multi-line ranges", () => {
    expect(formatLineRange(12, 12)).toBe("L12");
    expect(formatLineRange(12, 28)).toBe("L12-L28");
  });
});

describe("buildCodeReference + JSON round trip", () => {
  it("builds a workspace-relative reference and survives serialize/parse", () => {
    const ref = buildCodeReference({
      absPath: "/ws/src/a.ts",
      startLine: 3,
      endLine: 5,
      text: "const a = 1;",
      languageId: "typescript",
      workspaceRoot: "/ws",
    });
    expect(ref.pathMode).toBe(CODE_REF_PATH_MODE.WORKSPACE_RELATIVE);
    expect(ref.path).toBe("src/a.ts");
    expect(ref.fileName).toBe("a.ts");

    const parsed = parseCodeRef(serializeCodeRef(ref));
    expect(parsed).toEqual(ref);
  });

  it("parseCodeRef rejects malformed JSON and missing fields", () => {
    expect(parseCodeRef("")).toBeNull();
    expect(parseCodeRef("not json")).toBeNull();
    expect(parseCodeRef(JSON.stringify({ path: "a" }))).toBeNull();
  });
});

describe("marker round trip", () => {
  it("serializes a JSON-array marker and parses it back, preserving fields and reveal path", () => {
    const ref = buildCodeReference({
      absPath: "/ws/src/a.ts",
      startLine: 7,
      endLine: 9,
      text: "x",
      workspaceRoot: "/ws",
    });
    const marker = serializeCodeRefMarker(ref);
    // 新格式：正文为 JSON 数组（不是 pipe 分隔，也不是对象）。
    expect(marker.startsWith('<ref:["')).toBe(true);
    const parsed = parseCodeRefMarker(marker)!;
    expect(parsed.fileName).toBe("a.ts");
    expect(parsed.path).toBe("src/a.ts");
    expect(parsed.startLine).toBe(7);
    expect(parsed.endLine).toBe(9);
    expect(absolutePathFromMarker(parsed)).toBe("/ws/src/a.ts");
  });

  it("array marker survives Windows backslash paths without breaking separators", () => {
    const ref = buildCodeReference({
      absPath: "D:\\日常工作\\ce.json",
      startLine: 11,
      endLine: 35,
      text: "x",
      // 文件不在工作区根下 → 绝对路径，path 含反斜杠。
      workspaceRoot: "D:\\other",
    });
    const marker = serializeCodeRefMarker(ref);
    const parsed = parseCodeRefMarker(marker)!;
    expect(parsed.path).toBe("D:\\日常工作\\ce.json");
    expect(parsed.fileName).toBe("ce.json");
    expect(parsed.startLine).toBe(11);
    expect(parsed.endLine).toBe(35);
  });

  it("still parses the legacy pipe-delimited marker (historical messages)", () => {
    const parsed = parseCodeRefMarker(
      "<ref:ce.json|workspace_relative|ce.json|D:\\日常工作|11|35>",
    )!;
    expect(parsed.fileName).toBe("ce.json");
    expect(parsed.pathMode).toBe(CODE_REF_PATH_MODE.WORKSPACE_RELATIVE);
    expect(parsed.path).toBe("ce.json");
    expect(parsed.workspaceRoot).toBe("D:\\日常工作");
    expect(parsed.startLine).toBe(11);
    expect(parsed.endLine).toBe(35);
  });

  it("returns null for non-marker strings and malformed markers", () => {
    expect(parseCodeRefMarker("hello")).toBeNull();
    expect(parseCodeRefMarker("<ref:too|few>")).toBeNull();
    expect(parseCodeRefMarker('<ref:["only","three","fields"]>')).toBeNull();
  });
});
