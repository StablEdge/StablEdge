import { describe, expect, it } from "vitest";

import {
  drawerKeyForThread,
  partitionSidebarThreads,
  SIDEBAR_DRAWER_KEY_CICD,
  SIDEBAR_DRAWER_KEY_GLOBAL,
  SIDEBAR_DRAWER_KEY_PENDING_RECOVERY,
  SIDEBAR_DRAWER_KEY_UNRESOLVED_PROJECT,
} from "./constants";

describe("drawerKeyForThread", () => {
  it("未选中对话时不强行指向全局", () => {
    expect(drawerKeyForThread(null)).toBeNull();
    expect(drawerKeyForThread(undefined)).toBeNull();
  });

  it("无项目绑定的对话归全局抽屉", () => {
    expect(drawerKeyForThread({ id: "global", workspaceUuid: null })).toBe(
      SIDEBAR_DRAWER_KEY_GLOBAL,
    );
    expect(drawerKeyForThread({ id: "global" })).toBe(SIDEBAR_DRAWER_KEY_GLOBAL);
  });

  it("项目对话返回所属项目 uuid", () => {
    expect(drawerKeyForThread({ id: "known", workspaceUuid: "ws-alpha" })).toBe("ws-alpha");
  });

  it("缺失项目记录的对话归待恢复抽屉", () => {
    expect(
      drawerKeyForThread(
        { id: "orphan", workspaceUuid: "ws-missing" },
        new Set(["ws-alpha"]),
        new Set(["orphan"]),
      ),
    ).toBe(SIDEBAR_DRAWER_KEY_PENDING_RECOVERY);
  });

  it("完整性报告确认前把未知绑定放入待解析分组", () => {
    expect(
      drawerKeyForThread(
        { id: "unknown", workspaceUuid: "ws-missing" },
        new Set(["ws-alpha"]),
        new Set(),
      ),
    ).toBe(SIDEBAR_DRAWER_KEY_UNRESOLVED_PROJECT);
  });

  it("CI/CD 对话展开 CI/CD 抽屉而不是所属项目", () => {
    expect(
      drawerKeyForThread(
        { id: "ci", workspaceUuid: "ws-alpha" },
        new Set(["ws-alpha"]),
        new Set(),
        new Set(["ci"]),
      ),
    ).toBe(SIDEBAR_DRAWER_KEY_CICD);
  });
});

describe("partitionSidebarThreads", () => {
  it("严格区分全局、已登记项目和待恢复对话", () => {
    const threads = [
      { id: "global", workspaceUuid: null },
      { id: "known", workspaceUuid: "ws-alpha" },
      { id: "orphan", workspaceUuid: "ws-missing" },
    ];

    const result = partitionSidebarThreads(threads, new Set(["ws-alpha"]), new Set(["orphan"]));

    expect(result.global.map((thread) => thread.id)).toEqual(["global"]);
    expect(result.byWorkspace.get("ws-alpha")?.map((thread) => thread.id)).toEqual(["known"]);
    expect(result.pendingRecovery.map((thread) => thread.id)).toEqual(["orphan"]);
    expect(result.unresolvedProject).toEqual([]);
  });

  it("已恢复的 workspace 优先于陈旧孤儿报告", () => {
    const result = partitionSidebarThreads(
      [{ id: "restored", workspaceUuid: "ws-restored" }],
      new Set(["ws-restored"]),
      new Set(["restored"]),
    );

    expect(result.byWorkspace.get("ws-restored")?.map((thread) => thread.id)).toEqual(["restored"]);
    expect(result.pendingRecovery).toEqual([]);
  });

  it("已绑定的 CI/CD 对话只进 CI/CD 桶，项目桶与计数排除它们", () => {
    const threads = [
      { id: "ci", workspaceUuid: "ws-alpha" },
      { id: "plain", workspaceUuid: "ws-alpha" },
      { id: "global", workspaceUuid: null },
    ];

    const result = partitionSidebarThreads(
      threads,
      new Set(["ws-alpha"]),
      new Set(),
      new Set(["ci"]),
    );

    expect(result.cicd.map((thread) => thread.id)).toEqual(["ci"]);
    expect(result.byWorkspace.get("ws-alpha")?.map((thread) => thread.id)).toEqual(["plain"]);
    expect(result.global.map((thread) => thread.id)).toEqual(["global"]);
  });

  it("不传 CI/CD 绑定时 CI/CD 桶为空", () => {
    const result = partitionSidebarThreads(
      [{ id: "a", workspaceUuid: null }],
      new Set(),
      new Set(),
    );
    expect(result.cicd).toEqual([]);
  });
});
