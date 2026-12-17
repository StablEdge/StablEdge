import { describe, expect, it } from "vitest";
import type { ThreadLinkGroup } from "./threadLinkApi";
import {
  arrangeCapsuleTabs,
  canStartMergeDrag,
  planReorder,
  resolveMergeTarget,
} from "./capsuleLayout";
import { THREAD_LINK_MAX_SLAVES } from "./constants";
import { summarizeDots } from "./linkStatus";

function group(master: string, slaves: string[]): ThreadLinkGroup {
  return {
    master_thread_id: master,
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: slaves.map((id, i) => ({
      thread_id: id,
      workspace_uuid: null,
      sort_order: i,
      created_at_ms: 1,
      cross_workspace: false,
      report_state: null,
      report_seq: 0,
      report_at_ms: null,
    })),
  };
}

const groups = { m: group("m", ["s1", "s2", "s3"]) };
const collapsed = () => false;
const pinned = (id: string) => id === "m";

describe("arrangeCapsuleTabs", () => {
  it("未固定且未选中从对话时胶囊里只有主标签，已开的从对话标签收进下拉，没有占位", () => {
    const layout = arrangeCapsuleTabs(["x", "s2", "m", "s1"], groups, collapsed, "x");
    expect(layout.order).toEqual(["x", "m"]);
    expect(layout.runs.m).toEqual({
      masterId: "m",
      openSlaves: [],
      ghostSlaves: [],
      slaveCount: 3,
      expanded: false,
    });
    expect(layout.capsuleOf).toEqual({ m: "m" });
  });

  it("固定展开时已开的从对话按从对话顺序全部紧跟主标签，未开的显示占位", () => {
    const layout = arrangeCapsuleTabs(["x", "s2", "m", "s1"], groups, pinned, "x");
    expect(layout.order).toEqual(["x", "m", "s1", "s2"]);
    expect(layout.runs.m).toEqual({
      masterId: "m",
      openSlaves: ["s1", "s2"],
      ghostSlaves: ["s3"],
      slaveCount: 3,
      expanded: true,
    });
    expect(layout.capsuleOf).toEqual({ m: "m", s1: "m", s2: "m" });
  });

  it("固定展开且从对话全开时没有占位", () => {
    const layout = arrangeCapsuleTabs(["m", "s3", "s1", "s2"], groups, pinned, "m");
    expect(layout.order).toEqual(["m", "s1", "s2", "s3"]);
    expect(layout.runs.m?.ghostSlaves).toEqual([]);
  });

  it("选中从对话时只有它紧跟主标签", () => {
    const layout = arrangeCapsuleTabs(["s1", "m", "x", "s2"], groups, collapsed, "s2");
    expect(layout.order).toEqual(["m", "s2", "x"]);
    expect(layout.runs.m?.openSlaves).toEqual(["s2"]);
    expect(layout.capsuleOf).toEqual({ m: "m", s2: "m" });
  });

  it("主对话没开着时从对话标签按原位显示", () => {
    const layout = arrangeCapsuleTabs(["s1", "x"], groups, pinned, null);
    expect(layout.order).toEqual(["s1", "x"]);
    expect(layout.runs).toEqual({});
  });
});

describe("planReorder / resolveMergeTarget", () => {
  const layout = arrangeCapsuleTabs(["x", "m", "s1"], groups, collapsed, "s1");

  it("拖到胶囊里任意标签都换算为主对话", () => {
    expect(resolveMergeTarget(layout, "s1")).toBe("m");
    expect(resolveMergeTarget(layout, "x")).toBe("x");
  });

  it("胶囊内拖动调整从对话顺序（落在主标签后 = 排到第一个）", () => {
    const later = arrangeCapsuleTabs(["x", "m", "s3"], groups, collapsed, "s3");
    expect(planReorder(groups, later, "s3", "m", "after")).toEqual({
      kind: "slaves",
      masterId: "m",
      slaveIds: ["s3", "s1", "s2"],
    });
  });

  it("从胶囊拖到外面即解除", () => {
    expect(planReorder(groups, layout, "s1", "x", "before")).toEqual({
      kind: "unlink",
      slaveId: "s1",
      then: { targetId: "x", placement: "before" },
    });
  });

  it("普通标签落在胶囊中间时排到胶囊之后", () => {
    expect(planReorder(groups, layout, "x", "s1", "before")).toEqual({
      kind: "tabs",
      dragId: "x",
      targetId: "m",
      placement: "after",
    });
  });
});

describe("canStartMergeDrag", () => {
  const layout = arrangeCapsuleTabs(["x", "m", "s1", "y"], groups, collapsed, "s1");
  it("普通标签拖到普通标签或标签组上：可进入合并态", () => {
    expect(canStartMergeDrag(groups, layout, "x", "y")).toBe(true);
    expect(canStartMergeDrag(groups, layout, "x", "m")).toBe(true);
    expect(canStartMergeDrag(groups, layout, "x", "s1")).toBe(true);
  });
  it("主对话标签（整组）或组内标签作源：中区只排序，不进入合并态", () => {
    expect(canStartMergeDrag(groups, layout, "m", "x")).toBe(false);
    expect(canStartMergeDrag(groups, layout, "s1", "m")).toBe(false);
  });
  it("从对话已满时仍进入合并态，由提示条说明上限", () => {
    const slaves = Array.from({ length: THREAD_LINK_MAX_SLAVES }, (_, i) => `f${i}`);
    const full = { m: group("m", slaves) };
    const fullLayout = arrangeCapsuleTabs(["x", "m"], full, collapsed, "x");
    expect(canStartMergeDrag(full, fullLayout, "x", "m")).toBe(true);
  });
});

describe("summarizeDots", () => {
  it("报错排最前，超出上限计入 +N", () => {
    const summary = summarizeDots(["idle", "run", "error", "wait", "idle", "idle"]);
    expect(summary.tones).toEqual(["error", "wait", "run", "idle"]);
    expect(summary.overflow).toBe(2);
    expect(summary.hasError).toBe(true);
  });
});
