import { describe, expect, it } from "vitest";
import type { GitChange } from "../../generated/commands";
import { DAY_MS } from "./commitFileConstants";
import {
  artifactDirOf,
  groupCommitChanges,
  isArtifactChange,
  timeBucketOf,
} from "./commitFileGroups";

const ROOT = "D:\\proj";
const NOW = new Date(2026, 9, 25, 15, 0, 0);
const TODAY_9AM = new Date(2026, 9, 25, 9, 0, 0).getTime();

function change(rel: string, status: GitChange["status"], mtime: number | null = null): GitChange {
  return { path: `${ROOT}\\${rel.replace(/\//g, "\\")}`, status, mtime_ms: mtime };
}

describe("产物识别", () => {
  it("按目录段命中，返回到命中段为止的产物目录；按后缀命中返回所在目录", () => {
    expect(artifactDirOf("src-tauri/target/debug/x.exe")).toBe("src-tauri/target");
    expect(artifactDirOf("web/node_modules/a/index.js")).toBe("web/node_modules");
    expect(artifactDirOf("python/app/__pycache__/m.cpython-312.pyc")).toBe(
      "python/app/__pycache__",
    );
    expect(artifactDirOf("logs/run.log")).toBe("logs");
    expect(artifactDirOf("debug.log")).toBe("");
    expect(artifactDirOf("src/build.ts")).toBeNull();
    expect(artifactDirOf("src/Distribution/a.ts")).toBeNull();
  });

  it("只有未跟踪的文件算产物：已跟踪的 build/ 文件是仓库有意纳入的", () => {
    expect(isArtifactChange(ROOT, change("build/gen.ts", "untracked"))).toBe(true);
    expect(isArtifactChange(ROOT, change("build/gen.ts", "modified"))).toBe(false);
  });
});

describe("时间分组", () => {
  it("今天 / 近 7 天 / 更早 / 未知", () => {
    expect(timeBucketOf(TODAY_9AM, NOW)).toBe("today");
    expect(timeBucketOf(TODAY_9AM - 6 * DAY_MS, NOW)).toBe("week");
    expect(timeBucketOf(TODAY_9AM - 8 * DAY_MS, NOW)).toBe("older");
    expect(timeBucketOf(null, NOW)).toBe("unknown");
  });

  it("产物单独拎出并按文件数排序；其余按桶顺序、桶内新的在前", () => {
    const changes = [
      change("src/old.ts", "modified", TODAY_9AM - 30 * DAY_MS),
      change("src/a.ts", "modified", TODAY_9AM),
      change("src/b.ts", "modified", TODAY_9AM + 1000),
      change("src/gone.ts", "deleted"),
      change("dist/x.js", "untracked", TODAY_9AM),
      change("node_modules/a/1.js", "untracked", TODAY_9AM),
      change("node_modules/a/2.js", "untracked", TODAY_9AM),
    ];
    const groups = groupCommitChanges(ROOT, changes, "time", NOW);
    expect(groups.regular.map((g) => g.key)).toEqual(["today", "older", "unknown"]);
    expect(groups.regular[0].changes.map((c) => c.path)).toEqual([
      changes[2].path,
      changes[1].path,
    ]);
    expect(groups.artifacts.map((g) => [g.key, g.changes.length])).toEqual([
      ["node_modules", 2],
      ["dist", 1],
    ]);
    expect(groups.artifactCount).toBe(3);
  });
});

describe("目录分组", () => {
  it("按顶层目录，仓库根下的散文件排最后", () => {
    const changes = [
      change("README.md", "modified"),
      change("src/a.ts", "modified"),
      change("docs/x.md", "added"),
      change("src/deep/b.ts", "modified"),
    ];
    const groups = groupCommitChanges(ROOT, changes, "folder", NOW);
    expect(groups.regular.map((g) => [g.key, g.changes.length])).toEqual([
      ["docs", 1],
      ["src", 2],
      ["", 1],
    ]);
    expect(groups.artifacts).toEqual([]);
  });
});
