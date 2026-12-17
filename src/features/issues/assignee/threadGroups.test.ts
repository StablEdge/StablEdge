import { describe, expect, it } from "vitest";
import { PANEL_NO_WORKSPACE_KEY, PANEL_THREAD_PREVIEW } from "./panelConstants";
import {
  groupThreads,
  initialExpansion,
  searchGroups,
  visibleRows,
  type PanelThreadSource,
} from "./threadGroups";

const WORKSPACES = [
  { uuid: "ws-desk", name: "桌面端" },
  { uuid: "ws-site", name: "官网" },
  { uuid: "ws-api", name: "接口" },
];

function thread(
  id: string,
  updatedAt: number,
  workspaceUuid?: string | null,
  title = id,
): PanelThreadSource {
  return { id, title, updatedAt, workspaceUuid };
}

const THREADS = [
  thread("d1", 40, "ws-desk", "桌面端改版"),
  thread("d2", 30, "ws-desk"),
  thread("d3", 20, "ws-desk"),
  thread("d4", 10, "ws-desk"),
  thread("s1", 50, "ws-site", "官网首页"),
  thread("a1", 60, "ws-api", "额度接口"),
  thread("x1", 70, null, "零散的对话"),
  thread("x2", 5, "ws-deleted"),
];

describe("groupThreads", () => {
  it("当前工作区第一，其余按最近活动，未归入工作区（含已删工作区）的排最后", () => {
    const groups = groupThreads(THREADS, WORKSPACES, "ws-desk");
    expect(groups.map((group) => group.key)).toEqual([
      "ws-desk",
      "ws-api",
      "ws-site",
      PANEL_NO_WORKSPACE_KEY,
    ]);
    expect(groups.map((group) => group.name)).toEqual(["桌面端", "接口", "官网", null]);
    expect(groups.map((group) => group.current)).toEqual([true, false, false, false]);
    expect(groups[3]?.rows.map((row) => row.id)).toEqual(["x1", "x2"]);
  });

  it("组内按最近活动从新到旧；排除的对话不进任何组", () => {
    const groups = groupThreads(THREADS, WORKSPACES, null, ["d1", "s1"]);
    const desk = groups.find((group) => group.key === "ws-desk");
    expect(desk?.rows.map((row) => row.id)).toEqual(["d2", "d3", "d4"]);
    expect(groups.some((group) => group.key === "ws-site")).toBe(false);
  });

  it("没有当前工作区时没有组标成当前", () => {
    const groups = groupThreads(THREADS, WORKSPACES, null);
    expect(groups.every((group) => !group.current)).toBe(true);
    expect(groups[0]?.key).toBe("ws-api");
  });
});

describe("searchGroups", () => {
  const groups = groupThreads(THREADS, WORKSPACES, "ws-desk");

  it("只留标题匹配（不分大小写）的对话，没有匹配的组去掉", () => {
    const found = searchGroups(groups, " 官网 ");
    expect(found.map((group) => group.key)).toEqual(["ws-site"]);
    expect(searchGroups(groups, "D2").flatMap((group) => group.rows.map((row) => row.id))).toEqual([
      "d2",
    ]);
    expect(searchGroups(groups, "对话").map((group) => group.key)).toEqual([
      PANEL_NO_WORKSPACE_KEY,
    ]);
  });

  it("空关键词原样返回", () => {
    expect(searchGroups(groups, "  ")).toEqual(groups);
  });
});

describe("initialExpansion / visibleRows", () => {
  const groups = groupThreads(THREADS, WORKSPACES, "ws-desk");

  it("展开当前工作区与选中对话所在组；选中的排在预览之外时那组列全", () => {
    expect(initialExpansion(groups, "")).toEqual({ open: ["ws-desk"], full: [] });
    expect(initialExpansion(groups, "d4")).toEqual({ open: ["ws-desk"], full: ["ws-desk"] });
    expect(initialExpansion(groups, "s1")).toEqual({ open: ["ws-desk", "ws-site"], full: [] });
  });

  it("既没有当前工作区也没选对话时展开第一组；没有组时什么都不展开", () => {
    const plain = groupThreads(THREADS, WORKSPACES, null);
    expect(initialExpansion(plain, "")).toEqual({ open: ["ws-api"], full: [] });
    expect(initialExpansion([], "")).toEqual({ open: [], full: [] });
  });

  it("先列最近几条并给出其余条数；列全或搜索中时全部列出", () => {
    const desk = groups[0]!;
    const preview = visibleRows(desk, false, false);
    expect(preview.rows).toHaveLength(PANEL_THREAD_PREVIEW);
    expect(preview.rest).toBe(desk.rows.length - PANEL_THREAD_PREVIEW);
    expect(visibleRows(desk, true, false)).toEqual({ rows: desk.rows, rest: 0 });
    expect(visibleRows(desk, false, true)).toEqual({ rows: desk.rows, rest: 0 });
    const small = groups.find((group) => group.key === "ws-site")!;
    expect(visibleRows(small, false, false)).toEqual({ rows: small.rows, rest: 0 });
  });
});
