// @vitest-environment jsdom
/** 分组镜像的写操作：先乐观改镜像，再写宿主（内存替身）；宿主失败时提示并按宿主退回。 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../api/sidebarFolders", async () => {
  const host = await import("./sidebarFolderTestHost");
  return host.fakeFolderApi;
});
vi.mock("../../../platform/listen", () => ({ listenFoldersChanged: async () => () => {} }));

import { useUndoToastStore } from "../../../shared/ui/undoToastStore";
import { SIDEBAR_FOLDER_HOST_FAILED_TOAST_ID } from "./constants";
import { MAX_SIDEBAR_FOLDERS_PER_WORKSPACE, useSidebarFolderStore } from "./sidebarFolderStore";
import { fakeFolderHost, seedFolders } from "./sidebarFolderTestHost";

const WS = "ws-1";
const OTHER_WS = "ws-2";

const store = () => useSidebarFolderStore.getState();
const foldersOf = (ws = WS) => store().foldersByWorkspace[ws] ?? [];
const hostFolderOf = (id: string) => fakeFolderHost.folders.find((folder) => folder.id === id);

async function create(name = "运维", ws = WS): Promise<string> {
  const id = await store().createFolder(ws, name);
  if (!id) throw new Error("folder not created");
  return id;
}

/** 等宿主失败后的那次重读落进镜像。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("sidebarFolderStore（宿主镜像）", () => {
  beforeEach(() => {
    store().reset();
    seedFolders({ foldersByWorkspace: {}, folderIdByThread: {} }, useSidebarFolderStore);
    useUndoToastStore.getState().dismiss();
  });

  it("创建：裁掉首尾空白，id 由宿主发；空名与超上限不调宿主", async () => {
    const id = await create("  运维  ");
    expect(id.startsWith("folder-")).toBe(true);
    expect(foldersOf()).toEqual([
      { id, name: "运维", icon: "folder", color: "neutral", pinned: false },
    ]);
    expect(fakeFolderHost.calls).toEqual([`create ${WS} 运维`]);

    expect(await store().createFolder(WS, "   ")).toBeNull();
    for (let index = 1; index < MAX_SIDEBAR_FOLDERS_PER_WORKSPACE; index += 1) {
      expect(await store().createFolder(WS, `组${index}`)).not.toBeNull();
    }
    const calls = fakeFolderHost.calls.length;
    expect(await store().createFolder(WS, "再多一个")).toBeNull();
    expect(fakeFolderHost.calls).toHaveLength(calls);
  });

  it("创建时带上合法的图标 / 颜色，非法值交给宿主用默认", async () => {
    const id = await store().createFolder(WS, "值班", { icon: "bug", color: "nope" as never });
    expect(foldersOf()[0]).toMatchObject({ id, icon: "bug", color: "neutral" });
  });

  it("更新名称 / 图标 / 颜色并写宿主；非法值与空名忽略", async () => {
    const id = await create("运维");
    await store().updateFolder(WS, id, { name: "值班", icon: "bug", color: "danger" });
    const expected = { name: "值班", icon: "bug", color: "danger" };
    expect(foldersOf()[0]).toMatchObject(expected);
    expect(hostFolderOf(id)).toMatchObject(expected);

    const calls = fakeFolderHost.calls.length;
    await store().updateFolder(WS, id, {
      name: "   ",
      icon: "not-an-icon" as never,
      color: "not-a-color" as never,
    });
    await store().updateFolder(WS, id, { icon: "not-an-icon" as never });
    expect(foldersOf()[0]).toMatchObject(expected);
    expect(fakeFolderHost.calls).toHaveLength(calls);
  });

  it("置顶 / 取消置顶只影响本项目的那个分组", async () => {
    const id = await create("运维");
    const other = await create("值班");
    const pinnedOf = () => foldersOf().map((folder) => folder.pinned);
    await store().togglePinFolder(WS, id);
    expect(pinnedOf()).toEqual([true, false]);
    expect(hostFolderOf(id)?.pinned).toBe(true);

    await store().togglePinFolder(OTHER_WS, other);
    expect(pinnedOf()).toEqual([true, false]);

    await store().togglePinFolder(WS, id);
    expect(pinnedOf()).toEqual([false, false]);
  });

  it("重命名忽略空名，也不会改到别的项目的同名 id", async () => {
    const id = await create("运维");
    await store().renameFolder(WS, id, "  值班  ");
    expect(foldersOf()[0].name).toBe("值班");
    await store().renameFolder(WS, id, "   ");
    await store().renameFolder(OTHER_WS, id, "串项目");
    expect(foldersOf()[0].name).toBe("值班");
    expect(hostFolderOf(id)?.name).toBe("值班");
  });

  it("移动只接受本项目存在的子抽屉，null 表示移出；没变时不调宿主", async () => {
    const id = await create();
    await store().moveThread(WS, "thread-1", id);
    expect(store().folderIdByThread["thread-1"]).toBe(id);
    expect(fakeFolderHost.assignments.get("thread-1")).toBe(id);

    const calls = fakeFolderHost.calls.length;
    await store().moveThread(WS, "thread-1", "folder-missing");
    await store().moveThread(WS, "thread-1", id);
    expect(fakeFolderHost.calls).toHaveLength(calls);
    expect(store().folderIdByThread["thread-1"]).toBe(id);

    await store().moveThread(WS, "thread-1", null);
    expect(store().folderIdByThread["thread-1"]).toBeUndefined();
    expect(fakeFolderHost.assignments.has("thread-1")).toBe(false);
  });

  it("删除子抽屉把组内对话退回根层，别的分组的归属不动", async () => {
    const id = await create();
    const other = await create("另一个");
    await store().moveThread(WS, "thread-1", id);
    await store().moveThread(WS, "thread-2", other);

    await store().deleteFolder(WS, id);
    expect(foldersOf().map((folder) => folder.id)).toEqual([other]);
    expect(store().folderIdByThread).toEqual({ "thread-2": other });
    expect(hostFolderOf(id)).toBeUndefined();
  });

  it("删除项目后只清镜像里这个项目的分组与归属（库里的由宿主清）", async () => {
    const keep = await create("保留");
    const elsewhere = await create("别处", OTHER_WS);
    await store().moveThread(WS, "thread-1", keep);
    await store().moveThread(OTHER_WS, "thread-2", elsewhere);
    const calls = fakeFolderHost.calls.length;

    store().forgetWorkspace(WS);
    expect(store().foldersByWorkspace[WS]).toBeUndefined();
    expect(store().folderIdByThread).toEqual({ "thread-2": elsewhere });
    expect(foldersOf(OTHER_WS)).toHaveLength(1);
    expect(fakeFolderHost.calls).toHaveLength(calls);
  });

  it("宿主写入失败：给轻提示，并按宿主退回乐观改动", async () => {
    const id = await create("运维");
    fakeFolderHost.failing = true;
    await store().renameFolder(WS, id, "改不成");
    expect(useUndoToastStore.getState().current?.testId).toBe(SIDEBAR_FOLDER_HOST_FAILED_TOAST_ID);
    await settle();
    expect(foldersOf()[0].name).toBe("运维");
  });

  it("宿主新建失败：不追加分组、返回 null", async () => {
    fakeFolderHost.failing = true;
    expect(await store().createFolder(WS, "运维")).toBeNull();
    expect(foldersOf()).toEqual([]);
    expect(useUndoToastStore.getState().current?.testId).toBe(SIDEBAR_FOLDER_HOST_FAILED_TOAST_ID);
  });
});
