import { describe, expect, it } from "vitest";
import { placeBubble } from "./bubblePlacement";
import { DOCK_CHIP_Z_OPEN, type DockChipKind } from "./constants";
import {
  chunkDockRows,
  computeDockLayout,
  EMPTY_METRICS,
  FIT_ALL,
  fitChip,
  fullWidth,
  layoutRow,
  restWidth,
  sortDockEntries,
  type DockChipMetrics,
  type DockEntry,
} from "./dockLayout";

const PRECISION = 2;

/** 只有标题一段的胶囊。 */
function titled(title: number): DockChipMetrics {
  return { segments: [title], secondary: [false], action: 0 };
}

function range(count: number): number[] {
  return Array.from({ length: count }, (_v, i) => i);
}

describe("chunkDockRows", () => {
  it.each([
    [1, [1]],
    [4, [4]],
    [5, [4, 1]],
    [8, [4, 4]],
    [11, [4, 4, 3]],
  ])("%i 个胶囊按每行 4 个、余数放最后一行", (count, sizes) => {
    expect(chunkDockRows(range(count)).map((row) => row.length)).toEqual(sizes);
  });
});

describe("restWidth", () => {
  it.each([
    [720, 175.5],
    [1080, 265.5],
    [493, 118.75],
  ])("满行 4 个时行宽 %i 的静止宽是 %s", (rowWidth, width) => {
    expect(restWidth(rowWidth, 4)).toBeCloseTo(width, PRECISION);
  });

  it("每行内部等分，不跨行对齐", () => {
    expect(restWidth(720, 1)).toBe(720);
  });
});

describe("sortDockEntries", () => {
  it("先按档位（要操作 → 运行中 → 只展示），同档按首次出现先后", () => {
    const entries: Pick<DockEntry, "kind" | "order">[] = [
      { kind: "todo", order: 0 },
      { kind: "terminal", order: 1 },
      { kind: "changes", order: 2 },
      { kind: "subagent", order: 3 },
      { kind: "integration", order: 4 },
    ];
    expect(sortDockEntries(entries).map((entry) => entry.kind)).toEqual([
      "changes",
      "integration",
      "terminal",
      "subagent",
      "todo",
    ]);
  });
});

describe("layoutRow", () => {
  it("不悬停时整行等分", () => {
    const row = layoutRow(720, [titled(60), titled(60), titled(60), titled(60)], -1);
    expect(row.map((chip) => chip.left)).toEqual([0, 181.5, 363, 544.5]);
    expect(row.every((chip) => chip.width === 175.5 && !chip.stacked)).toBe(true);
  });

  it("最小档悬停第 3 个：拉到全宽 445，左边两张叠压错开 30，右边一张收窄", () => {
    const hoveredMetrics: DockChipMetrics = {
      segments: [120, 80, 193],
      secondary: [false, false, true],
      action: 0,
    };
    expect(fullWidth(hoveredMetrics)).toBe(445);
    const row = layoutRow(720, [titled(60), titled(60), hoveredMetrics, titled(40)], 2);

    expect(row[2].hovered).toBe(true);
    expect(row[2].width).toBe(445);
    expect(row[2].left).toBeCloseTo(181.33, PRECISION);

    expect(row[0].stacked && row[1].stacked).toBe(true);
    expect(row[0].width).toBeCloseTo(145.33, PRECISION);
    expect(row[1].width).toBeCloseTo(145.33, PRECISION);
    expect(row[1].left - row[0].left).toBeCloseTo(30, PRECISION);
    expect(row[0].visible).toBeCloseTo(30, PRECISION);
    expect(row[1].left + row[1].width).toBeLessThanOrEqual(row[2].left);

    expect(row[3].stacked).toBe(false);
    expect(row[3].width).toBeCloseTo(87.67, PRECISION);
    expect(row[3].left + row[3].width).toBeCloseTo(720, PRECISION);
  });

  it.each([0, 1, 2, 3])("内容再长也不溢出行尾（悬停第 %i 个）", (hovered) => {
    const rowWidth = 493;
    const metrics = range(4).map((i) =>
      i === hovered ? titled(2000) : { ...titled(80), segments: [80, 120] },
    );
    const row = layoutRow(rowWidth, metrics, hovered);
    for (const chip of row) {
      expect(chip.left).toBeGreaterThanOrEqual(0);
      expect(chip.left + chip.width).toBeLessThanOrEqual(rowWidth + 0.5);
    }
    expect(row[hovered].width).toBeLessThan(rowWidth);
  });
});

describe("fitChip", () => {
  const metrics: DockChipMetrics = {
    segments: [60, 40, 100],
    secondary: [false, false, true],
    action: 50,
  };

  it("没量到尺寸时全部露出", () => {
    expect(fitChip(EMPTY_METRICS, 100)).toBe(FIT_ALL);
  });

  it("够宽：内容全露、按钮露出，内容区留出按钮的位置", () => {
    const fit = fitChip(metrics, 400);
    expect(fit.cut).toEqual([false, false, false]);
    expect(fit.showAction).toBe(true);
    expect(fit.clip).toBe(false);
    expect(fit.mainMaxWidth).toBe(302);
  });

  it("放不下按钮时先藏按钮，次要文字露半截并渐隐", () => {
    const fit = fitChip(metrics, 200);
    expect(fit.showAction).toBe(false);
    expect(fit.cut).toEqual([false, false, false]);
    expect(fit.clip).toBe(true);
    expect(fit.mainMaxWidth).toBeNull();
  });

  it("次要文字露不出 48px 时整段藏起", () => {
    const fit = fitChip(metrics, 150);
    expect(fit.cut).toEqual([false, false, true]);
    expect(fit.clip).toBe(false);
  });

  it("短段放不下就整段藏起，标题永远在", () => {
    const fit = fitChip(metrics, 120);
    expect(fit.cut).toEqual([false, true, true]);
    expect(fit.iconOnly).toBe(false);
  });

  it("标题被截住时渐隐，太窄只留图标", () => {
    expect(fitChip(metrics, 90).clip).toBe(true);
    expect(fitChip(metrics, 90).iconOnly).toBe(false);
    expect(fitChip(metrics, 50).iconOnly).toBe(true);
  });
});

describe("computeDockLayout", () => {
  function entries(kinds: DockChipKind[]): DockEntry[] {
    return kinds.map((kind, order) => ({ kind, order, metrics: titled(60) }));
  }

  it("5 个分两行，第二行一个铺满，高度是两行加一个间距", () => {
    const layout = computeDockLayout(
      720,
      entries(["todo", "changes", "subagent", "terminal", "ci"]),
      null,
      null,
    );
    expect(layout.height).toBe(66);
    expect(layout.slots.changes?.top).toBe(0);
    expect(layout.slots.todo?.top).toBe(36);
    expect(layout.slots.todo?.width).toBe(720);
  });

  it("悬停的那一行其余胶囊描边、悬停的在上层；打开泡泡的胶囊层级最高", () => {
    const layout = computeDockLayout(
      720,
      entries(["changes", "subagent", "terminal", "todo"]),
      "subagent",
      "todo",
    );
    expect(layout.slots.subagent?.outlined).toBe(false);
    expect(layout.slots.changes?.outlined).toBe(true);
    expect(layout.slots.subagent?.zIndex).toBeGreaterThan(layout.slots.terminal?.zIndex ?? 0);
    expect(layout.slots.todo?.zIndex).toBe(DOCK_CHIP_Z_OPEN);
  });

  it("没有胶囊时高度为 0", () => {
    expect(computeDockLayout(720, [], null, null).height).toBe(0);
  });

  function answered(kinds: DockChipKind[]): DockEntry[] {
    return entries(kinds).map((entry) => ({ ...entry, reserved: entry.kind === "decision" }));
  }

  const FOUR: DockChipKind[] = ["decision", "changes", "subagent", "plan"];

  it("4 个胶囊答完第一个（待确认），剩下 3 个从左边起等分排满，不留空位", () => {
    const before = computeDockLayout(720, entries(FOUR), null, null);
    const after = computeDockLayout(720, answered(FOUR), null, null);
    const cw = restWidth(720, 3);
    expect(before.slots.changes?.left).toBeGreaterThan(0);
    expect(after.slots.changes?.left).toBe(0);
    expect(after.slots.changes?.width).toBeCloseTo(cw, PRECISION);
    expect(after.slots.plan?.left).toBeCloseTo(720 - cw, PRECISION);
    expect(after.slots.decision?.width).toBe(0);
    expect(after.height).toBe(before.height);
  });

  it("只剩占位的待确认时停靠条高度不变，下一轮整个移走后才归零", () => {
    expect(computeDockLayout(720, answered(["decision"]), null, null).height).toBe(30);
    expect(computeDockLayout(720, [], null, null).height).toBe(0);
  });

  it("窄宽度下悬停让位时答完待确认，剩下的也从左边起排，不留出它的位置", () => {
    const layout = computeDockLayout(160, answered(FOUR), "subagent", null);
    expect(layout.slots.changes?.left).toBe(0);
    expect(layout.slots.decision?.width).toBe(0);
  });
});

describe("placeBubble", () => {
  it("按胶囊中心居中，夹在停靠条以内", () => {
    expect(placeBubble("schedList", 720, 0, 175.5)).toEqual({
      left: 0,
      width: 560,
      arrowLeft: 87.75,
    });
    expect(placeBubble("todo", 720, 544.5, 175.5)).toEqual({
      left: 320,
      width: 400,
      arrowLeft: 312.25,
    });
  });

  it("停靠条比泡泡窄时泡泡收到停靠条宽", () => {
    expect(placeBubble("schedList", 493, 0, 118.75).width).toBe(493);
  });

  it("改动汇总的泡泡铺满停靠条，尖角仍指向胶囊中心", () => {
    expect(placeBubble("changes", 1100, 0, 1100)).toEqual({
      left: 0,
      width: 1100,
      arrowLeft: 550,
    });
    expect(placeBubble("changes", 720, 181.5, 175.5)).toEqual({
      left: 0,
      width: 720,
      arrowLeft: 269.25,
    });
    expect(placeBubble("changes", 493, 0, 118.75).width).toBe(493);
  });

  it("尖角离泡泡左右边至少 16px", () => {
    expect(placeBubble("todo", 720, 715, 5).arrowLeft).toBe(384);
    expect(placeBubble("todo", 720, 0, 4).arrowLeft).toBe(16);
  });

  it("宽度没量到时用首选宽", () => {
    expect(placeBubble("plan", 0, 0, 0)).toEqual({ left: 0, width: 460, arrowLeft: 16 });
    expect(placeBubble("changes", 0, 0, 0).width).toBe(400);
  });
});
