import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StorageOverview as StorageOverviewWire } from "../generated/commands";

const { invokeCmd } = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../platform/invoke", () => ({ invokeCmd }));
vi.mock("../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));

import { useConfigStore } from "./configStore";
import { STORAGE_OVERVIEW_TTL_MS, isStorageOverviewFresh } from "./storageOverview";

const WIRE: StorageOverviewWire = {
  conversations_count: 3,
  total_bytes: 100,
  file_count: 9,
  conversations_dir: "D:/u/conversations",
  user_root: "D:/u",
  conversations_bytes: 10,
  worktrees_bytes: 40,
  worktrees_git_bytes: 30,
  database_bytes: 20,
  cache_bytes: 5,
  plugin_bytes: 15,
  plugin_data_path: "E:/plugins",
  ai_runtime_bytes: 4,
  other_bytes: 6,
  skipped_entries: 2,
  knowledge_base_bytes: 700,
  knowledge_base_path: "D:/kb",
};

describe("loadStorageOverview", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(WIRE);
    useConfigStore.setState({ storageOverview: null, storageOverviewLoading: false });
  });

  it("把宿主的分项原样映射过来", async () => {
    await useConfigStore.getState().loadStorageOverview();
    const overview = useConfigStore.getState().storageOverview;
    expect(overview).toMatchObject({
      totalBytes: 100,
      worktreesBytes: 40,
      worktreesGitBytes: 30,
      databaseBytes: 20,
      cacheBytes: 5,
      otherBytes: 6,
      skippedEntries: 2,
      pluginDataPath: "E:/plugins",
    });
    expect(useConfigStore.getState().storageOverviewLoading).toBe(false);
  });

  it("缓存期内再次进入不重新统计，force 时重新统计", async () => {
    await useConfigStore.getState().loadStorageOverview();
    await useConfigStore.getState().loadStorageOverview();
    expect(invokeCmd).toHaveBeenCalledTimes(1);

    await useConfigStore.getState().loadStorageOverview({ force: true });
    expect(invokeCmd).toHaveBeenCalledTimes(2);
  });

  it("缓存过期后重新统计", async () => {
    await useConfigStore.getState().loadStorageOverview();
    const current = useConfigStore.getState().storageOverview!;
    useConfigStore.setState({
      storageOverview: { ...current, fetchedAtMs: current.fetchedAtMs - STORAGE_OVERVIEW_TTL_MS },
    });
    await useConfigStore.getState().loadStorageOverview();
    expect(invokeCmd).toHaveBeenCalledTimes(2);
  });

  it("统计失败时保留旧结果并结束加载状态", async () => {
    await useConfigStore.getState().loadStorageOverview();
    invokeCmd.mockRejectedValueOnce(new Error("boom"));
    await useConfigStore.getState().loadStorageOverview({ force: true });
    expect(useConfigStore.getState().storageOverview?.totalBytes).toBe(100);
    expect(useConfigStore.getState().storageOverviewLoading).toBe(false);
  });

  it("清理产出后强制刷新概览", async () => {
    await useConfigStore.getState().loadStorageOverview();
    invokeCmd.mockResolvedValueOnce({
      deleted_dirs: 1,
      deleted_files: 2,
      cutoff_date: "2024-01-01",
      failed_dirs: 0,
    });
    await useConfigStore.getState().cleanupOldOutputs();
    expect(invokeCmd).toHaveBeenCalledTimes(3);
  });
});

describe("isStorageOverviewFresh", () => {
  it("没有结果时不新鲜", () => {
    expect(isStorageOverviewFresh(null, 0)).toBe(false);
  });
});
