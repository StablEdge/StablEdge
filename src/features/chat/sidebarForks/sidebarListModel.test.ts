import { describe, expect, it } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import { buildForkUnits, canRestoreFork, unitUpdatedAt } from "./forkTree";
import { buildSidebarListModel, kidParentsOf } from "./sidebarListModel";

function thread(id: string, updatedAt: number, patch: Partial<Thread> = {}): Thread {
  return { id, title: id, createdAt: 0, updatedAt, ...patch };
}

function fork(id: string, parent: string, updatedAt: number, patch: Partial<Thread> = {}): Thread {
  return thread(id, updatedAt, {
    forkedFrom: { threadId: parent, anchorTurnId: "t", forkedAt: updatedAt },
    ...patch,
  });
}

const ids = (units: { thread: Thread }[]) => units.map((unit) => unit.thread.id);

describe("buildForkUnits：fork 挂到同列最上层原对话下，只缩一级", () => {
  it("fork 的 fork 一路挂到最上层原对话下，子行按最近更新排", () => {
    const units = buildForkUnits(
      [thread("a", 1), fork("a1", "a", 5), fork("a11", "a1", 9), thread("b", 3)],
      {},
    );
    expect(ids(units)).toEqual(["a", "b"]);
    expect(units[0].kids.map((kid) => kid.id)).toEqual(["a11", "a1"]);
    expect(unitUpdatedAt(units[0])).toBe(9);
  });

  it("原对话不在这一列、置顶的 fork、已释放的 fork 都单独成条", () => {
    const units = buildForkUnits(
      [
        thread("a", 1),
        fork("x", "elsewhere", 2),
        fork("p", "a", 3, { isPinned: true }),
        fork("r", "a", 4),
      ],
      { r: "a" },
    );
    expect(ids(units)).toEqual(["a", "x", "p", "r"]);
    expect(units[0].kids).toEqual([]);
  });

  it("数据成环时不死循环，环上的对话各自成条、一条不丢", () => {
    const units = buildForkUnits([fork("a", "b", 1), fork("b", "a", 2)], {});
    expect(ids(units).sort()).toEqual(["a", "b"]);
  });

  it("放回原对话下：只有原对话还在这一列时才可以", () => {
    expect(canRestoreFork("r", [thread("a", 1)], { r: "a" })).toBe(true);
    expect(canRestoreFork("r", [thread("b", 1)], { r: "a" })).toBe(false);
    expect(canRestoreFork("r", [thread("a", 1)], {})).toBe(false);
  });
});

describe("buildSidebarListModel：置顶 + 最近 6 条（Q344）", () => {
  const many = Array.from({ length: 9 }, (_, index) => thread(`t${index}`, 100 - index));

  it("置顶不占名额，其余取最近 6 条，剩余条数单独算", () => {
    const model = buildSidebarListModel(
      [thread("pin", 0, { isPinned: true }), ...many],
      {},
      6,
      null,
    );
    expect(ids(model.pinned)).toEqual(["pin"]);
    expect(ids(model.visible)).toEqual(["t0", "t1", "t2", "t3", "t4", "t5"]);
    expect(model.remaining).toBe(3);
    expect(model.kept).toBeNull();
    expect(model.canCollapse).toBe(false);
  });

  it("原对话连同 fork 算 1 条；fork 更新会把整条顶到前面", () => {
    const model = buildSidebarListModel([...many, fork("f", "t8", 200)], {}, 6, null);
    expect(ids(model.visible)[0]).toBe("t8");
    expect(model.visible[0].kids.map((kid) => kid.id)).toEqual(["f"]);
    expect(model.remaining).toBe(3);
    expect(kidParentsOf(model).get("f")).toBe("t8");
  });

  it("已释放的 fork 单独占一条", () => {
    const model = buildSidebarListModel([...many, fork("f", "t8", 200)], { f: "t8" }, 6, null);
    expect(ids(model.visible)[0]).toBe("f");
    expect(model.remaining).toBe(4);
  });

  it("当前对话不在范围里时临时保留在底部，不计入剩余条数", () => {
    const model = buildSidebarListModel(many, {}, 6, "t8");
    expect(model.kept?.thread.id).toBe("t8");
    expect(model.remaining).toBe(2);
  });

  it("连续点选期间已切走的那条也留在底部，排在当前对话前，都不计入剩余", () => {
    const model = buildSidebarListModel(many, {}, 6, "t8", "t7");
    expect(model.lingering?.thread.id).toBe("t7");
    expect(model.kept?.thread.id).toBe("t8");
    expect(model.remaining).toBe(1);
    expect(buildSidebarListModel(many, {}, 6, "t8", "t8").lingering).toBeNull();
    expect(buildSidebarListModel(many, {}, 6, "t8", "t2").lingering).toBeNull();
  });

  it("当前对话是范围外那条的 fork 时，保留整条", () => {
    const model = buildSidebarListModel([...many, fork("f", "t8", 0)], {}, 6, "f");
    expect(model.kept?.thread.id).toBe("t8");
  });

  it("全部展开且超过默认条数时可收起；为空时标 empty", () => {
    expect(buildSidebarListModel(many, {}, 16, null).canCollapse).toBe(true);
    expect(buildSidebarListModel(many.slice(0, 3), {}, 6, null).canCollapse).toBe(false);
    expect(buildSidebarListModel([], {}, 6, null).empty).toBe(true);
  });
});
