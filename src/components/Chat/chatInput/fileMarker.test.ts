import { describe, expect, it } from "vitest";

import { parseFileMarker, serializeFileMarker } from "./fileMarker";

describe("fileMarker", () => {
  it("兼容旧的三段文件 marker", () => {
    expect(parseFileMarker("<file:file-1|note.md|D:/workspace/note.md>")).toEqual({
      id: "file-1",
      name: "note.md",
      path: "D:/workspace/note.md",
      isDirectory: false,
    });
  });

  it("序列化并解析目录 marker", () => {
    const marker = serializeFileMarker({
      id: "file-1",
      name: "docs",
      path: "D:/workspace/docs",
      isDirectory: true,
    });

    expect(marker).toBe("<file:file-1|docs|D:/workspace/docs|directory>");
    expect(parseFileMarker(marker)?.isDirectory).toBe(true);
  });
});
