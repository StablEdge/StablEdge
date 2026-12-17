// @vitest-environment jsdom
/** 旧 localStorage 分组 → user.db 的一次性导入（`folderImport`）。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ importFolders: vi.fn() }));
vi.mock("../../../api/sidebarFolders", () => ({ importFolders: host.importFolders }));

import {
  clearAccountScopeToken,
  installAccountScopeToken,
  resetAccountScopeForTest,
} from "../../../platform/accountScope";
import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { PERSIST_KEY } from "../../../platform/storage";
import { useUndoToastStore } from "../../../shared/ui/undoToastStore";
import {
  FOLDER_IMPORT_FAILED_TOAST_ID,
  FOLDER_IMPORT_OUTCOME,
  importLegacyFolders,
  legacyFolderEntries,
} from "./folderImport";

const LEGACY = JSON.stringify({
  state: {
    foldersByWorkspace: {
      "ws-1": [
        { id: "f1", name: "运维", icon: "bug", color: "danger", pinned: true },
        { id: "f2" },
        { name: "没有 id 的跳过" },
      ],
    },
    folderIdByThread: { t1: "f1", t2: "f1", t3: "f2" },
  },
  version: 0,
});

const legacy = () => scopedLocalStorage.getItem(PERSIST_KEY.SIDEBAR_FOLDERS_V1);
const migrated = () => scopedLocalStorage.getItem(PERSIST_KEY.SIDEBAR_FOLDERS_V1_MIGRATED);

describe("importLegacyFolders", () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    resetAccountScopeForTest();
    installAccountScopeToken({
      authTenantId: "tenant",
      principalKey: "user-a",
      storageTenantKey: "tenant",
      storageUserKey: "user-a",
      generation: 1,
    });
    host.importFolders.mockReset();
    useUndoToastStore.getState().dismiss();
  });
  afterEach(() => {
    resetAccountScopeForTest();
  });

  it("导入成功：按项目与旧顺序带上组员，写标记，旧键保留", async () => {
    scopedLocalStorage.setItem(PERSIST_KEY.SIDEBAR_FOLDERS_V1, LEGACY);
    host.importFolders.mockResolvedValue(2);

    expect(await importLegacyFolders()).toBe(FOLDER_IMPORT_OUTCOME.IMPORTED);
    expect(host.importFolders).toHaveBeenCalledWith([
      {
        workspaceId: "ws-1",
        id: "f1",
        name: "运维",
        icon: "bug",
        color: "danger",
        pinned: true,
        threadIds: ["t1", "t2"],
      },
      {
        workspaceId: "ws-1",
        id: "f2",
        name: "f2",
        icon: null,
        color: null,
        pinned: false,
        threadIds: ["t3"],
      },
    ]);
    expect(migrated()).not.toBeNull();
    expect(legacy()).toBe(LEGACY);
  });

  it("宿主回 0（别的窗口已导过）或本来就没有旧数据：同样写标记", async () => {
    host.importFolders.mockResolvedValue(0);
    expect(await importLegacyFolders()).toBe(FOLDER_IMPORT_OUTCOME.IMPORTED);
    expect(host.importFolders).toHaveBeenCalledWith([]);
    expect(migrated()).not.toBeNull();
  });

  it("导入失败：不写标记、旧键保留，给一条不挡界面的提示", async () => {
    scopedLocalStorage.setItem(PERSIST_KEY.SIDEBAR_FOLDERS_V1, LEGACY);
    host.importFolders.mockRejectedValue(new Error("host down"));

    expect(await importLegacyFolders()).toBe(FOLDER_IMPORT_OUTCOME.FAILED);
    expect(migrated()).toBeNull();
    expect(legacy()).toBe(LEGACY);
    expect(useUndoToastStore.getState().current?.testId).toBe(FOLDER_IMPORT_FAILED_TOAST_ID);
  });

  it("已导入过、或作用域未就绪：不调宿主", async () => {
    scopedLocalStorage.setItem(PERSIST_KEY.SIDEBAR_FOLDERS_V1_MIGRATED, "1");
    expect(await importLegacyFolders()).toBe(FOLDER_IMPORT_OUTCOME.SKIPPED);

    // 测试模式下 reset 回到 uninitialized 会落到测试令牌；退出 / 换号途中（frozen）才是没有令牌。
    clearAccountScopeToken();
    expect(await importLegacyFolders()).toBe(FOLDER_IMPORT_OUTCOME.SKIPPED);
    expect(host.importFolders).not.toHaveBeenCalled();
  });
});

describe("legacyFolderEntries", () => {
  it("认不出的结构当没有旧数据", () => {
    expect(legacyFolderEntries(null)).toEqual([]);
    expect(legacyFolderEntries("not json")).toEqual([]);
    expect(legacyFolderEntries(JSON.stringify({ state: { foldersByWorkspace: [] } }))).toEqual([]);
  });
});
