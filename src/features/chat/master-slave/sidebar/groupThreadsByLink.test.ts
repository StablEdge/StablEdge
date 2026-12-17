import { describe, expect, it } from "vitest";
import type { Thread } from "../../../../entities/chat/types";
import type { ThreadLinkGroup } from "../threadLinkApi";
import {
  groupThreadsByLink,
  orderLinkGroupsAmongProjects,
  splitLinkMasters,
} from "./groupThreadsByLink";

function thread(id: string, updatedAt: number, workspaceUuid: string | null = "ws-a"): Thread {
  return { id, title: id, createdAt: 0, updatedAt, workspaceUuid };
}

function group(
  master: string,
  slaves: { id: string; ws?: string | null; order?: number }[],
  cross = false,
): ThreadLinkGroup {
  return {
    master_thread_id: master,
    master_workspace_uuid: "ws-a",
    cross_workspace: cross,
    slaves: slaves.map((slave, index) => ({
      thread_id: slave.id,
      workspace_uuid: slave.ws ?? "ws-a",
      sort_order: slave.order ?? index,
      created_at_ms: 0,
      cross_workspace: cross,
      report_state: null,
      report_seq: 0,
      report_at_ms: null,
    })),
  };
}

describe("groupThreadsByLink", () => {
  it("同项目组只剔除从对话，主对话留在列表里", () => {
    const threads = [thread("m", 1), thread("s1", 5), thread("s2", 2), thread("x", 3)];
    const view = groupThreadsByLink(threads, { m: group("m", [{ id: "s1" }, { id: "s2" }]) });
    expect(view.visibleThreads.map((t) => t.id)).toEqual(["m", "x"]);
    expect(view.crossGroups).toEqual([]);
    expect(view.activity.m).toBe(5);
  });

  it("跨项目组把主从都移出项目，并按最近活动排序、从对话按 sort_order", () => {
    const threads = [
      thread("m1", 1),
      thread("s1", 2, "ws-b"),
      thread("m2", 9),
      thread("s2", 3, "ws-b"),
      thread("s3", 4, "ws-b"),
    ];
    const view = groupThreadsByLink(threads, {
      m1: group("m1", [{ id: "s1", ws: "ws-b" }], true),
      m2: group(
        "m2",
        [
          { id: "s2", ws: "ws-b", order: 2 },
          { id: "s3", ws: "ws-b", order: 1 },
        ],
        true,
      ),
    });
    expect(view.visibleThreads).toEqual([]);
    expect(view.crossGroups.map((g) => g.master.id)).toEqual(["m2", "m1"]);
    expect(view.crossGroups[0].slaves.map((t) => t.id)).toEqual(["s2", "s3"]);
  });

  it("主对话未载入时整组按无关系处理", () => {
    const threads = [thread("s1", 1)];
    const view = groupThreadsByLink(threads, { m: group("m", [{ id: "s1" }]) });
    expect(view.visibleThreads.map((t) => t.id)).toEqual(["s1"]);
  });

  it("未载入的从对话不进组", () => {
    const view = groupThreadsByLink([thread("m", 1)], {
      m: group("m", [{ id: "gone", ws: "ws-b" }], true),
    });
    expect(view.crossGroups[0].slaves).toEqual([]);
  });
});

describe("splitLinkMasters", () => {
  it("主对话按组内最近活动置顶，置顶对话不受影响地留在其余列表", () => {
    const pinned = { ...thread("p", 100), isPinned: true };
    const threads = [pinned, thread("m1", 1), thread("m2", 2), thread("x", 3)];
    const groups = {
      m1: group("m1", [{ id: "s1" }]),
      m2: group("m2", [{ id: "s2" }]),
    };
    const { masters, rest } = splitLinkMasters(threads, groups, { m1: 50, m2: 2 });
    expect(masters.map((t) => t.id)).toEqual(["m1", "m2"]);
    expect(rest.map((t) => t.id)).toEqual(["p", "x"]);
  });

  it("跨项目组的主对话不算同项目主对话", () => {
    const { masters } = splitLinkMasters(
      [thread("m", 1)],
      { m: group("m", [{ id: "s" }], true) },
      {},
    );
    expect(masters).toEqual([]);
  });
});

describe("orderLinkGroupsAmongProjects", () => {
  const ws = (uuid: string, pinned: boolean) => ({ uuid, is_pinned: pinned });

  it("组行插在置顶项目之后、普通项目之前，项目原顺序不变", () => {
    const view = groupThreadsByLink([thread("m", 1), thread("s", 1, "ws-b")], {
      m: group("m", [{ id: "s", ws: "ws-b" }], true),
    });
    const entries = orderLinkGroupsAmongProjects(
      [ws("p1", true), ws("p2", true), ws("r1", false), ws("r2", false)],
      view.crossGroups,
    );
    expect(
      entries.map((e) => (e.kind === "link" ? `link:${e.link.master.id}` : e.workspace.uuid)),
    ).toEqual(["p1", "p2", "link:m", "r1", "r2"]);
  });

  it("没有普通项目时组行排在最后；没有组时原样返回", () => {
    const view = groupThreadsByLink([thread("m", 1), thread("s", 1)], {
      m: group("m", [{ id: "s" }], true),
    });
    const entries = orderLinkGroupsAmongProjects([ws("p1", true)], view.crossGroups);
    expect(entries.map((e) => e.kind)).toEqual(["project", "link"]);
    expect(orderLinkGroupsAmongProjects([ws("r1", false)], []).map((e) => e.kind)).toEqual([
      "project",
    ]);
  });
});
