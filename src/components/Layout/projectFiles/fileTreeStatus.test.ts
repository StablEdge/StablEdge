import { describe, expect, it } from "vitest";
import {
  aggregateStatus,
  diffStatus,
  hasMatch,
  markerStatus,
  valueForPath,
} from "./fileTreeStatus";

describe("valueForPath", () => {
  it("returns the value for an exact path match", () => {
    expect(valueForPath({ "/ws/a.ts": "added" }, "/ws/a.ts")).toBe("added");
    expect(valueForPath({ "/ws/a.ts": "added" }, "/ws/b.ts")).toBeUndefined();
  });

  it("matches across separator differences (Windows backslash vs git slash)", () => {
    // git status 可能产出正斜杠 / 混排路径；编辑器打开路径是反斜杠。
    expect(valueForPath({ "C:/repo/sub/a.ts": "untracked" }, "C:\\repo\\sub\\a.ts")).toBe(
      "untracked",
    );
    expect(valueForPath({ "C:\\repo\\a.ts": "added" }, "C:/repo/a.ts")).toBe("added");
  });

  it("ignores trailing separators", () => {
    expect(valueForPath({ "/ws/dir/": "added" }, "/ws/dir")).toBe("added");
  });
});

describe("hasMatch", () => {
  it("matches a file by exact path", () => {
    expect(hasMatch({ "/ws/a.ts": 1 }, "/ws/a.ts", false)).toBe(true);
    expect(hasMatch({ "/ws/a.ts": 1 }, "/ws/b.ts", false)).toBe(false);
  });

  it("does not bubble to a file from a descendant", () => {
    expect(hasMatch({ "/ws/dir/a.ts": 1 }, "/ws/dir", false)).toBe(false);
  });

  it("bubbles to a directory from any descendant", () => {
    expect(hasMatch({ "/ws/dir/sub/a.ts": 1 }, "/ws/dir", true)).toBe(true);
    expect(hasMatch({ "/ws/dir/sub/a.ts": 1 }, "/ws", true)).toBe(true);
  });

  it("does not match a sibling sharing a name prefix", () => {
    // "/ws/dirX" must not match the directory "/ws/dir".
    expect(hasMatch({ "/ws/dirX/a.ts": 1 }, "/ws/dir", true)).toBe(false);
  });

  it("normalizes separators and trailing slashes", () => {
    expect(hasMatch({ "C:\\repo\\src\\a.ts": 1 }, "C:/repo/src", true)).toBe(true);
    expect(hasMatch({ "/ws/a.ts": 1 }, "/ws/", true)).toBe(true);
  });
});

describe("markerStatus", () => {
  it("prefers error over warning", () => {
    expect(markerStatus({ "/ws/a.ts": 1 }, { "/ws/a.ts": 1 }, "/ws/a.ts", false)).toBe("error");
  });

  it("falls back to warning when no error", () => {
    expect(markerStatus({}, { "/ws/a.ts": 1 }, "/ws/a.ts", false)).toBe("warning");
  });

  it("returns null when neither matches", () => {
    expect(markerStatus({}, {}, "/ws/a.ts", false)).toBeNull();
  });
});

describe("diffStatus", () => {
  it("reports diff when a change matches", () => {
    expect(diffStatus({ "/ws/a.ts": "modified" }, "/ws/a.ts", false)).toBe("diff");
  });

  it("returns null when no change matches", () => {
    expect(diffStatus({}, "/ws/a.ts", false)).toBeNull();
  });
});

/** 改成按表建索引之前的逐条扫表实现，作为对照口径。 */
function scanNormalize(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}
function scanHasMatch(map: Record<string, unknown>, path: string, isDir: boolean): boolean {
  const norm = scanNormalize(path);
  return Object.keys(map).some((key) => {
    const nk = scanNormalize(key);
    return nk === norm || (isDir && nk.startsWith(`${norm}/`));
  });
}
function scanValueForPath<T>(map: Record<string, T>, path: string): T | undefined {
  const norm = scanNormalize(path);
  return Object.entries(map).find(([key]) => scanNormalize(key) === norm)?.[1];
}

describe("indexed lookup keeps the scan semantics", () => {
  const map: Record<string, string> = {
    "C:\\repo\\src\\a.ts": "modified",
    "C:/repo/src/deep/x/y.ts": "untracked",
    "C:\\repo\\dirX\\b.ts": "added",
    "C:/repo/odd//double.ts": "modified",
    "/abs/root.ts": "added",
    "C:\\repo\\dup.ts": "first",
    "C:/repo/dup.ts": "second",
    "C:\\repo\\folder\\": "untracked",
  };
  const probes = [
    "C:\\repo",
    "C:/repo/",
    "C:\\repo\\src",
    "C:\\repo\\src\\a.ts",
    "C:\\repo\\src\\deep",
    "C:\\repo\\src\\deep\\x",
    "C:\\repo\\dir",
    "C:\\repo\\dirX",
    "C:\\repo\\odd",
    "C:\\repo\\odd\\",
    "C:\\repo\\dup.ts",
    "C:\\repo\\folder",
    "C:\\other",
    "/",
    "/abs",
    "",
  ];

  it("matches the scan for files and directories alike", () => {
    for (const path of probes) {
      for (const isDir of [false, true]) {
        expect(hasMatch(map, path, isDir), `${path} dir=${isDir}`).toBe(
          scanHasMatch(map, path, isDir),
        );
      }
      expect(valueForPath(map, path), path).toBe(scanValueForPath(map, path));
    }
  });

  it("keeps the first key when several keys normalize to the same path", () => {
    expect(valueForPath(map, "C:/repo/dup.ts")).toBe("first");
  });

  it("answers from the new contents once the store swaps in a new map", () => {
    const before = { "C:\\repo\\a.ts": "modified" };
    expect(hasMatch(before, "C:\\repo\\b.ts", false)).toBe(false);
    const after = { ...before, "C:\\repo\\b.ts": "added" };
    expect(hasMatch(after, "C:\\repo\\b.ts", false)).toBe(true);
    expect(valueForPath(after, "C:/repo/b.ts")).toBe("added");
    expect(hasMatch(before, "C:\\repo\\b.ts", false)).toBe(false);
  });

  it("stays correct on a large untracked tree (tens of thousands of entries)", () => {
    // 没被忽略的 venv：3 万多条未跟踪文件，旧实现每个节点都要把它们扫一遍。
    const big: Record<string, string> = {};
    for (let i = 0; i < 30_000; i += 1) {
      big[`D:\\proj\\.venv\\Lib\\site-packages\\pkg${i % 300}\\m${i}.py`] = "untracked";
    }
    big["D:\\proj\\src\\main.ts"] = "modified";
    expect(hasMatch(big, "D:\\proj\\.venv", true)).toBe(true);
    expect(hasMatch(big, "D:\\proj\\.venv\\Lib\\site-packages\\pkg7", true)).toBe(true);
    expect(hasMatch(big, "D:\\proj\\src", true)).toBe(true);
    expect(hasMatch(big, "D:\\proj\\docs", true)).toBe(false);
    expect(hasMatch(big, "D:\\proj\\README.md", false)).toBe(false);
    expect(valueForPath(big, "D:/proj/src/main.ts")).toBe("modified");
  });
});

describe("aggregateStatus priority error > warning > diff", () => {
  it("error wins over warning and diff", () => {
    const status = aggregateStatus(
      { "/ws/a.ts": 1 },
      { "/ws/a.ts": 1 },
      { "/ws/a.ts": "modified" },
      "/ws/a.ts",
      false,
    );
    expect(status).toBe("error");
  });

  it("warning wins over diff", () => {
    const status = aggregateStatus(
      {},
      { "/ws/a.ts": 1 },
      { "/ws/a.ts": "modified" },
      "/ws/a.ts",
      false,
    );
    expect(status).toBe("warning");
  });

  it("diff when only a git change is present", () => {
    const status = aggregateStatus({}, {}, { "/ws/a.ts": "untracked" }, "/ws/a.ts", false);
    expect(status).toBe("diff");
  });

  it("directory bubbles the highest-priority descendant status", () => {
    const status = aggregateStatus(
      { "/ws/dir/deep/err.ts": 1 },
      {},
      { "/ws/dir/other.ts": "modified" },
      "/ws/dir",
      true,
    );
    expect(status).toBe("error");
  });

  it("returns null when nothing matches", () => {
    expect(aggregateStatus({}, {}, {}, "/ws/a.ts", false)).toBeNull();
  });
});
