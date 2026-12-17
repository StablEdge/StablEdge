// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { Thread } from "../entities/chat/types";
import { scopedPersistStorage } from "../platform/scopedStorage";
import { STORAGE_KEY } from "../platform/storage";
import {
  migrateStoredSnapshot,
  readConversationTabs,
  registerTabsSnapshotExtras,
  restoreConversationTabs,
  writeConversationTabs,
  type CapsuleRecords,
  type ConversationTabsSnapshot,
} from "./chatTabsPersistence";

function snapshot(): ConversationTabsSnapshot {
  return {
    chatGroups: [
      { id: "g1", tabIds: ["t1", "t2"], activeId: "t2" },
      { id: "g2", tabIds: ["t3"], activeId: "t3" },
    ],
    focusedChatGroupId: "g2",
    openTabIds: ["t3"],
    activeThreadId: "t3",
  };
}

function thread(id: string, workspaceUuid: string | null = null): Thread {
  return { id, title: id, createdAt: 1, updatedAt: 1, cacheEpoch: 1, workspaceUuid };
}

beforeEach(() => {
  localStorage.clear();
  scopedPersistStorage.forgetHydration();
});

describe("conversation tabs persistence", () => {
  it("读取当前账号快照后才允许写入，并完整往返分栏与选中项", async () => {
    const expected = snapshot();
    writeConversationTabs({ ...expected, _loaded: true });
    expect(localStorage.getItem(STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1)).toBeNull();

    expect(await readConversationTabs()).toBeNull();
    writeConversationTabs({ ...expected, _loaded: true });

    expect(await readConversationTabs()).toEqual(expected);
  });

  it("损坏或不受版本支持的快照安全回退", async () => {
    localStorage.setItem(STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1, "not json");
    expect(await readConversationTabs()).toBeNull();
    localStorage.setItem(
      STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1,
      JSON.stringify({ version: 999, groups: [], focusedGroupId: "g1" }),
    );
    expect(await readConversationTabs()).toBeNull();
  });

  it("恢复时过滤已删除和已在其它窗口打开的对话，并修正组内选中项", () => {
    const value = snapshot();
    value.chatGroups[0].tabIds = ["t1", "deleted", "t2"];
    value.chatGroups[0].activeId = "deleted";
    value.chatGroups[1].tabIds = ["t2", "t3"];

    const restored = restoreConversationTabs(
      value,
      [thread("t1"), thread("t2", "ws-a"), thread("t3")],
      (threadId) => threadId === "t2",
    );

    expect(restored).toEqual({
      chatGroups: [
        { id: "g1", tabIds: ["t1"], activeId: "t1" },
        { id: "g2", tabIds: ["t3"], activeId: "t3" },
      ],
      focusedChatGroupId: "g2",
      openTabIds: ["t3"],
      activeThreadId: "t3",
    });
  });

  it("保存的标签全部失效时回退启动选对话规则", () => {
    expect(restoreConversationTabs(snapshot(), [], () => false)).toBeNull();
  });

  it("v1 快照迁移到 v2：标签照常恢复，胶囊记录为空，写回时升级为 v2", async () => {
    const hydrated: CapsuleRecords[] = [];
    registerTabsSnapshotExtras({
      capture: () => ({ m: { expanded: true } }),
      hydrate: (r) => hydrated.push(r),
    });
    const value = snapshot();
    localStorage.setItem(
      STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1,
      JSON.stringify({ version: 1, groups: value.chatGroups, focusedGroupId: "g2" }),
    );
    expect(await readConversationTabs()).toEqual(value);
    expect(hydrated[hydrated.length - 1]).toEqual({});

    writeConversationTabs({ ...value, _loaded: true });
    const stored = JSON.parse(
      localStorage.getItem(STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1) ?? "{}",
    ) as { version: number; capsules: CapsuleRecords };
    expect(stored.version).toBe(2);
    expect(stored.capsules).toEqual({ m: { expanded: true } });
    registerTabsSnapshotExtras(null);
  });

  it("v2 胶囊记录读入时丢掉非法字段", () => {
    const migrated = migrateStoredSnapshot({
      version: 2,
      groups: [],
      focusedGroupId: "g1",
      capsules: {
        m: { expanded: true, openSlaves: ["s1", 3, ""] },
        bad: "x",
      } as unknown as CapsuleRecords,
    });
    expect(migrated?.capsules).toEqual({ m: { expanded: true, openSlaves: ["s1"] } });
    expect(migrateStoredSnapshot({ version: 3 })).toBeNull();
  });

  it("前置标签随快照往返；恢复时丢掉已不在任何栏里的前置标志", async () => {
    const value: ConversationTabsSnapshot = { ...snapshot(), pinnedTabIds: ["t1", "t3"] };
    expect(await readConversationTabs()).toBeNull();
    writeConversationTabs({ ...value, _loaded: true });
    const read = await readConversationTabs();
    expect(read).toEqual(value);

    const restored = restoreConversationTabs(read, [thread("t2"), thread("t3")], () => false);
    expect(restored?.pinnedTabIds).toEqual(["t3"]);
  });

  it("没有前置标签时快照不带 pinnedTabIds，旧快照照常读入", async () => {
    expect(await readConversationTabs()).toBeNull();
    writeConversationTabs({ ...snapshot(), pinnedTabIds: [], _loaded: true });
    const stored = JSON.parse(
      localStorage.getItem(STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1) ?? "{}",
    ) as Record<string, unknown>;
    expect(stored).not.toHaveProperty("pinnedTabIds");
    expect(await readConversationTabs()).toEqual(snapshot());
  });

  it("用户重启前已关闭全部标签时保持空态，不重新打开最近对话", () => {
    const empty: ConversationTabsSnapshot = {
      chatGroups: [{ id: "g1", tabIds: [], activeId: null }],
      focusedChatGroupId: "g1",
      openTabIds: [],
      activeThreadId: null,
    };
    expect(restoreConversationTabs(empty, [thread("t1")], () => false)).toEqual(empty);
  });
});
