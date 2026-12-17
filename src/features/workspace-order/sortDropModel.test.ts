import { describe, expect, it } from "vitest";
import {
  applyUuidOrder,
  insertionLineY,
  isNoopGap,
  planSortDrop,
  rawGapIndex,
  reorderByGap,
  resolveSortGap,
  segmentGapBounds,
  type SortItem,
} from "./sortDropModel";

// 两个置顶 + 三个普通；每行标题中线分别在 y = 10, 30, 50, 70, 90。
const ITEMS: SortItem[] = [
  { uuid: "p1", pinned: true },
  { uuid: "p2", pinned: true },
  { uuid: "a", pinned: false },
  { uuid: "b", pinned: false },
  { uuid: "c", pinned: false },
];
const MIDLINES = [10, 30, 50, 70, 90];
const UUIDS = ITEMS.map((item) => item.uuid);

describe("rawGapIndex", () => {
  it("按越过的中线个数给出缝", () => {
    expect(rawGapIndex(MIDLINES, 0)).toBe(0);
    expect(rawGapIndex(MIDLINES, 10)).toBe(0);
    expect(rawGapIndex(MIDLINES, 11)).toBe(1);
    expect(rawGapIndex(MIDLINES, 60)).toBe(3);
    expect(rawGapIndex(MIDLINES, 500)).toBe(5);
  });

  it("指针停在列表上方（CI/CD / 全局抽屉）时落到第一个项目之上", () => {
    expect(rawGapIndex(MIDLINES, -200)).toBe(0);
  });
});

describe("segmentGapBounds", () => {
  it("置顶段与普通段各自的缝范围", () => {
    expect(segmentGapBounds(ITEMS, 0)).toEqual({ min: 0, max: 2 });
    expect(segmentGapBounds(ITEMS, 1)).toEqual({ min: 0, max: 2 });
    expect(segmentGapBounds(ITEMS, 3)).toEqual({ min: 2, max: 5 });
  });
});

describe("resolveSortGap / planSortDrop", () => {
  it("段内下移：普通项目 a 拖到 c 之下", () => {
    const plan = planSortDrop(ITEMS, "a", MIDLINES, 95);
    expect(plan).toEqual({ gap: 5, uuids: ["p1", "p2", "b", "c", "a"] });
  });

  it("段内上移：c 拖到 a 之上", () => {
    const plan = planSortDrop(ITEMS, "c", MIDLINES, 45);
    expect(plan).toEqual({ gap: 2, uuids: ["p1", "p2", "c", "a", "b"] });
  });

  it("置顶段内互换", () => {
    expect(planSortDrop(ITEMS, "p2", MIDLINES, 5)?.uuids).toEqual(["p2", "p1", "a", "b", "c"]);
  });

  it("普通项目越过段界往上：夹到普通段首，不进置顶段", () => {
    expect(resolveSortGap(ITEMS, "c", MIDLINES, 15)).toBe(2);
    expect(planSortDrop(ITEMS, "c", MIDLINES, 15)?.uuids).toEqual(["p1", "p2", "c", "a", "b"]);
  });

  it("置顶项目越过段界往下：夹到置顶段尾", () => {
    expect(resolveSortGap(ITEMS, "p1", MIDLINES, 95)).toBe(2);
    expect(planSortDrop(ITEMS, "p1", MIDLINES, 95)?.uuids).toEqual(["p2", "p1", "a", "b", "c"]);
  });

  it("指向 CI/CD / 全局（列表上方）：最高只到第一个项目之上", () => {
    expect(resolveSortGap(ITEMS, "p2", MIDLINES, -100)).toBe(0);
    expect(planSortDrop(ITEMS, "p2", MIDLINES, -100)?.uuids).toEqual(["p2", "p1", "a", "b", "c"]);
  });

  it("无置顶时普通项目可以一路拖到最上", () => {
    const plain = ITEMS.map((item) => ({ ...item, pinned: false }));
    expect(planSortDrop(plain, "c", MIDLINES, -100)?.uuids).toEqual(["c", "p1", "p2", "a", "b"]);
  });

  it("原位放下（自身上下两条缝）：不产生新顺序", () => {
    expect(planSortDrop(ITEMS, "b", MIDLINES, 60)).toEqual({ gap: 3, uuids: null });
    expect(planSortDrop(ITEMS, "b", MIDLINES, 80)).toEqual({ gap: 4, uuids: null });
  });

  it("越界被夹回原位时同样不写入", () => {
    // a 是普通段首，往上越过段界被夹回 gap 2 = 原位。
    expect(planSortDrop(ITEMS, "a", MIDLINES, -100)).toEqual({ gap: 2, uuids: null });
  });

  it("源项目不在列表 / 量测与列表不一致：无落点", () => {
    expect(planSortDrop(ITEMS, "zzz", MIDLINES, 10)).toBeNull();
    expect(planSortDrop(ITEMS, "a", [10, 30], 10)).toBeNull();
  });
});

describe("reorderByGap / isNoopGap", () => {
  it("计算新完整顺序", () => {
    expect(reorderByGap(UUIDS, "p1", 5)).toEqual(["p2", "a", "b", "c", "p1"]);
    expect(reorderByGap(UUIDS, "c", 0)).toEqual(["c", "p1", "p2", "a", "b"]);
    expect(reorderByGap(UUIDS, "a", 4)).toEqual(["p1", "p2", "b", "a", "c"]);
  });

  it("原位或越界返回 null", () => {
    expect(isNoopGap(2, 2)).toBe(true);
    expect(isNoopGap(2, 3)).toBe(true);
    expect(isNoopGap(2, 4)).toBe(false);
    expect(reorderByGap(UUIDS, "a", 2)).toBeNull();
    expect(reorderByGap(UUIDS, "a", 3)).toBeNull();
    expect(reorderByGap(UUIDS, "a", 9)).toBeNull();
    expect(reorderByGap(UUIDS, "missing", 0)).toBeNull();
  });
});

describe("insertionLineY", () => {
  const spans = [
    { top: 0, bottom: 20 },
    { top: 24, bottom: 44 },
  ];
  it("首尾贴边，中间取缝隙中点", () => {
    expect(insertionLineY(spans, 0)).toBe(0);
    expect(insertionLineY(spans, 1)).toBe(22);
    expect(insertionLineY(spans, 2)).toBe(44);
    expect(insertionLineY(spans, 3)).toBeNull();
    expect(insertionLineY([], 0)).toBeNull();
  });
});

describe("applyUuidOrder", () => {
  it("按 uuid 顺序重排，未列出的保持原相对顺序接在末尾", () => {
    const list = [{ uuid: "x" }, { uuid: "y" }, { uuid: "z" }];
    expect(applyUuidOrder(list, ["z", "x"]).map((item) => item.uuid)).toEqual(["z", "x", "y"]);
    expect(applyUuidOrder(list, ["ghost", "y"]).map((item) => item.uuid)).toEqual(["y", "x", "z"]);
  });
});
