// @vitest-environment jsdom
/**
 * 分组镜像与宿主的同步：首次全量、按 `folders_changed` 重读单个项目、失败退避、换账号。
 *
 * V11-6 回归（重启 / 登出再登录后组内成员不能丢）在 0.4.7 后由宿主保证：镜像清空后重拉，
 * 拿到的就是 user.db 里的那份；这里验证清空重拉后归属仍在、且不串账号。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FoldersChanged = (event: { payload: { workspace_id: string } }) => void;
const events = vi.hoisted(() => ({ handler: null as FoldersChanged | null, subscribed: 0 }));

vi.mock("../../../api/sidebarFolders", async () => {
  const host = await import("./sidebarFolderTestHost");
  return host.fakeFolderApi;
});
vi.mock("../../../platform/listen", () => ({
  listenFoldersChanged: async (handler: FoldersChanged) => {
    events.handler = handler;
    events.subscribed += 1;
    return () => {};
  },
}));

import { installAccountScopeToken, resetAccountScopeForTest } from "../../../platform/accountScope";
import { SIDEBAR_FOLDER_LOAD_RETRY_MS } from "./constants";
import { useSidebarFolderStore } from "./sidebarFolderStore";
import { fakeFolderHost, seedFolders } from "./sidebarFolderTestHost";

const WS_A = "ws-a";
const WS_B = "ws-b";

const folder = (id: string, pinned = false) => ({
  id,
  name: id.toUpperCase(),
  icon: "folder" as const,
  color: "neutral" as const,
  pinned,
});

const store = () => useSidebarFolderStore.getState();
const emit = (workspaceId: string) => events.handler?.({ payload: { workspace_id: workspaceId } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** 只种宿主（镜像保持未拉过），模拟启动。 */
function seedHost() {
  seedFolders({
    foldersByWorkspace: { [WS_A]: [folder("a1"), folder("a2", true)], [WS_B]: [folder("b1")] },
    folderIdByThread: { "thread-a1": "a1", "thread-b1": "b1" },
  });
}

describe("sidebarFolderStore 与宿主同步", () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    resetAccountScopeForTest();
    store().reset();
    seedHost();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAccountScopeForTest();
  });

  it("首次全量：按宿主显示顺序（置顶在前），再调不重拉", async () => {
    await store().ensureLoaded();
    expect(store().loaded).toBe(true);
    expect(store().foldersByWorkspace[WS_A].map((f) => f.id)).toEqual(["a2", "a1"]);
    expect(store().folderIdByThread).toEqual({ "thread-a1": "a1", "thread-b1": "b1" });
    expect(events.handler).not.toBeNull();

    await store().ensureLoaded();
    expect(fakeFolderHost.calls.filter((call) => call === "list *")).toHaveLength(1);
  });

  it("宿主的图标 / 颜色键前端不认识时补默认", async () => {
    fakeFolderHost.folders[0].icon = "future-icon";
    fakeFolderHost.folders[0].color = "future-color";
    await store().ensureLoaded();
    expect(store().foldersByWorkspace[WS_A].find((f) => f.id === "a1")).toMatchObject({
      icon: "folder",
      color: "neutral",
    });
  });

  it("folders_changed 只重读那个项目，别的项目不动", async () => {
    await store().ensureLoaded();
    fakeFolderHost.folders.find((f) => f.id === "a1")!.name = "终端改的名";
    fakeFolderHost.folders.find((f) => f.id === "b1")!.name = "还没通知";
    fakeFolderHost.assignments.set("thread-a2", "a1");

    emit(WS_A);
    await settle();
    expect(store().foldersByWorkspace[WS_A].find((f) => f.id === "a1")?.name).toBe("终端改的名");
    expect(store().folderIdByThread["thread-a2"]).toBe("a1");
    expect(store().foldersByWorkspace[WS_B][0].name).toBe("B1");
  });

  it("项目的分组被别处删光：重读后这个项目没有分组、归属一并清掉", async () => {
    await store().ensureLoaded();
    fakeFolderHost.folders = fakeFolderHost.folders.filter((f) => f.workspace_id !== WS_B);
    fakeFolderHost.assignments.delete("thread-b1");

    emit(WS_B);
    await settle();
    expect(store().foldersByWorkspace[WS_B]).toBeUndefined();
    expect(store().folderIdByThread).toEqual({ "thread-a1": "a1" });
  });

  it("全量拉取期间到的事件：拉完再整份重读一次", async () => {
    await store().ensureLoaded();
    store().reset();
    const loading = store().ensureLoaded();
    emit(WS_A);
    await loading;
    await settle();
    expect(fakeFolderHost.calls.filter((call) => call === "list *")).toHaveLength(3);
  });

  it("拉取失败后退避，过了退避时间才重试", async () => {
    fakeFolderHost.listFailing = true;
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    await store().ensureLoaded();
    expect(store().loaded).toBe(false);

    fakeFolderHost.listFailing = false;
    await store().ensureLoaded();
    expect(fakeFolderHost.calls.filter((call) => call === "list *")).toHaveLength(1);

    now.mockReturnValue(1_000 + SIDEBAR_FOLDER_LOAD_RETRY_MS);
    await store().ensureLoaded();
    expect(store().loaded).toBe(true);
  });

  it("换账号：reset 丢弃进行中的拉取，重拉后是新账号的数据", async () => {
    const stale = store().ensureLoaded();
    store().reset();
    seedFolders({ foldersByWorkspace: { [WS_B]: [folder("other")] }, folderIdByThread: {} });
    await stale;
    expect(store().loaded).toBe(false);
    expect(store().foldersByWorkspace).toEqual({});

    await store().ensureLoaded();
    expect(Object.keys(store().foldersByWorkspace)).toEqual([WS_B]);
    expect(store().folderIdByThread).toEqual({});
  });

  it("重启（镜像清空）两轮后组员仍在", async () => {
    await store().ensureLoaded();
    for (let round = 0; round < 2; round += 1) {
      store().reset();
      await store().ensureLoaded();
      expect(store().folderIdByThread).toEqual({ "thread-a1": "a1", "thread-b1": "b1" });
    }
  });

  it("作用域就绪时先导入旧数据再拉全量", async () => {
    installAccountScopeToken({
      authTenantId: "tenant",
      principalKey: "user-a",
      storageTenantKey: "tenant",
      storageUserKey: "user-a",
      generation: 1,
    });
    await store().ensureLoaded();
    expect(fakeFolderHost.calls.slice(0, 2)).toEqual(["import 0", "list *"]);
  });
});
