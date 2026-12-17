import { describe, expect, it } from "vitest";

import type { WorkspaceInfo } from "../../generated/commands";
import { isWorkspaceArchived, visibleWorkspaces } from "./visibleWorkspaces";

function ws(uuid: string, archivedAt: string | null = null): WorkspaceInfo {
  return {
    uuid,
    path: `/projects/${uuid}`,
    name: uuid,
    created_at: "2026-11-01T00:00:00Z",
    last_opened_at: "2026-11-01T00:00:00Z",
    is_pinned: false,
    kind: "local",
    ssh_profile_id: null,
    availability: "ok",
    archived_at: archivedAt,
  };
}

describe("visibleWorkspaces", () => {
  it("滤掉已归档项目，保持原顺序", () => {
    const list = [ws("a"), ws("b", "2026-11-20T08:00:00Z"), ws("c")];
    expect(visibleWorkspaces(list).map((item) => item.uuid)).toEqual(["a", "c"]);
    expect(isWorkspaceArchived(list[1])).toBe(true);
    expect(isWorkspaceArchived(list[0])).toBe(false);
  });

  it("没有归档项时返回同一个数组引用", () => {
    const list = [ws("a"), ws("b")];
    expect(visibleWorkspaces(list)).toBe(list);
  });

  it("空数组原样返回", () => {
    const list: WorkspaceInfo[] = [];
    expect(visibleWorkspaces(list)).toBe(list);
    expect(visibleWorkspaces(list)).toEqual([]);
  });
});
