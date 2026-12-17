// @vitest-environment jsdom
/** 0051：分组整组换位——镜像先换位，再把新顺序写进宿主；重读后仍是拖动后的顺序。 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../api/sidebarFolders", async () => {
  const host = await import("./sidebarFolderTestHost");
  return host.fakeFolderApi;
});
vi.mock("../../../platform/listen", () => ({ listenFoldersChanged: async () => () => {} }));

import { useSidebarFolderStore } from "./sidebarFolderStore";
import { fakeFolderHost, seedFolders } from "./sidebarFolderTestHost";

const WS = "ws-1";
const OTHER_WS = "ws-2";

const folder = (name: string, pinned = false) => ({
  id: `f-${name}`,
  name,
  icon: "folder" as const,
  color: "neutral" as const,
  pinned,
});

const store = () => useSidebarFolderStore.getState();
const names = (ws: string) => (store().foldersByWorkspace[ws] ?? []).map((f) => f.name);
const idOf = (name: string) => `f-${name}`;

describe("sidebarFolderStore.reorderFolders", () => {
  beforeEach(() => {
    store().reset();
    seedFolders(
      {
        foldersByWorkspace: {
          [WS]: [folder("A"), folder("B"), folder("C")],
          [OTHER_WS]: [folder("X"), folder("Y")],
        },
        folderIdByThread: {},
      },
      useSidebarFolderStore,
    );
  });

  it("按给定顺序重排，只动这个项目，分组本身与归属不变", async () => {
    await store().moveThread(WS, "t1", idOf("A"));
    await store().reorderFolders(WS, [idOf("C"), idOf("A"), idOf("B")]);
    expect(names(WS)).toEqual(["C", "A", "B"]);
    expect(names(OTHER_WS)).toEqual(["X", "Y"]);
    expect(store().folderIdByThread).toEqual({ t1: idOf("A") });
    expect(fakeFolderHost.calls.at(-1)).toBe(`reorder ${WS} f-C,f-A,f-B`);
  });

  it("未列出的分组按原相对顺序接在末尾；不认识与重复的 id 不发给宿主", async () => {
    await store().reorderFolders(WS, ["ghost", idOf("C"), idOf("C")]);
    expect(names(WS)).toEqual(["C", "A", "B"]);
    expect(fakeFolderHost.calls.at(-1)).toBe(`reorder ${WS} f-C`);
  });

  it("顺序没变时不产生新状态，也不调宿主", async () => {
    const before = store().foldersByWorkspace;
    await store().reorderFolders(WS, [idOf("A"), idOf("B"), idOf("C")]);
    await store().reorderFolders("missing-ws", ["x"]);
    expect(store().foldersByWorkspace).toBe(before);
    expect(fakeFolderHost.calls).toEqual([]);
  });

  it("新顺序落在宿主：清空镜像重拉后仍是拖动后的顺序", async () => {
    await store().reorderFolders(WS, [idOf("B"), idOf("C"), idOf("A")]);
    store().reset();
    await store().ensureLoaded();
    expect(names(WS)).toEqual(["B", "C", "A"]);
    expect(names(OTHER_WS)).toEqual(["X", "Y"]);
  });

  it("宿主显示顺序置顶在前：重读后置顶的分组排到最前", async () => {
    await store().togglePinFolder(WS, idOf("C"));
    await store().reload(WS);
    expect(names(WS)).toEqual(["C", "A", "B"]);
  });
});
