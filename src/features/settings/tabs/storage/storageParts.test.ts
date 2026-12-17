import { describe, expect, it } from "vitest";

import type { StorageOverview } from "../../../../stores/configStore";
import { formatShare, storageParts } from "./storageParts";

function overview(patch: Partial<StorageOverview>): StorageOverview {
  return {
    conversationsCount: 0,
    totalBytes: 0,
    fileCount: 0,
    conversationsDir: "",
    userRoot: "",
    conversationsBytes: 0,
    worktreesBytes: 0,
    worktreesGitBytes: 0,
    databaseBytes: 0,
    cacheBytes: 0,
    pluginBytes: 0,
    pluginDataPath: "",
    aiRuntimeBytes: 0,
    otherBytes: 0,
    skippedEntries: 0,
    knowledgeBaseBytes: 0,
    knowledgeBasePath: "",
    fetchedAtMs: 0,
    ...patch,
  };
}

describe("storageParts", () => {
  it("七项按固定顺序给出，占比之和为 1", () => {
    const parts = storageParts(
      overview({
        totalBytes: 200,
        conversationsBytes: 20,
        worktreesBytes: 80,
        databaseBytes: 40,
        cacheBytes: 10,
        pluginBytes: 30,
        aiRuntimeBytes: 0,
        otherBytes: 20,
      }),
    );
    expect(parts.map((p) => p.id)).toEqual([
      "conversations",
      "worktrees",
      "database",
      "cache",
      "plugins",
      "aiRuntime",
      "other",
    ]);
    expect(parts.reduce((sum, p) => sum + p.share, 0)).toBeCloseTo(1);
    expect(parts[1].share).toBeCloseTo(0.4);
    for (const part of parts) expect(part.swatchClass).toMatch(/^bg-/);
  });

  it("总量为 0 时占比都是 0，不出现 NaN", () => {
    for (const part of storageParts(overview({}))) expect(part.share).toBe(0);
  });

  it("占比保留一位小数", () => {
    expect(formatShare(0.4)).toBe("40");
    expect(formatShare(0.12345)).toBe("12.3");
    expect(formatShare(0)).toBe("0");
  });
});
