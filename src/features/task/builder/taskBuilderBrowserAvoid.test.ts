import { describe, expect, it } from "vitest";
import {
  boxesOverlap,
  clampIntoBox,
  cornerCandidates,
  intersectBoxes,
  placeBuilderInitially,
  resolveBuilderPlacement,
  sameAvoidLayout,
  snapBuilderAwayFromBrowsers,
  type AvoidBox,
  type BuilderAvoidLayout,
} from "./taskBuilderBrowserAvoid";

const SPACING = { margin: 16, gap: 8 };
const SIZE = { width: 400, height: 500 };
/** 1600×900 视口，顶部 36px 标题栏。 */
const AREA: AvoidBox = { x: 0, y: 36, width: 1600, height: 864 };
/** 画布：左侧 200px palette、顶部工具条下方。 */
const CANVAS: AvoidBox = { x: 200, y: 100, width: 1400, height: 800 };
const PREFERRED = { x: 1600 - 400 - 16, y: 36 + 16 };

function layout(obstacles: AvoidBox[], canvas: AvoidBox | null = CANVAS): BuilderAvoidLayout {
  return { area: AREA, canvas, obstacles };
}

function overlapsAny(position: { x: number; y: number }, obstacles: AvoidBox[]): boolean {
  const box = { ...position, ...SIZE };
  return obstacles.some((obstacle) => boxesOverlap(box, obstacle));
}

describe("taskBuilderBrowserAvoid 基础几何", () => {
  it("只贴边不算重叠", () => {
    expect(
      boxesOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 5, height: 5 }),
    ).toBe(false);
    expect(
      boxesOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 9, y: 9, width: 5, height: 5 }),
    ).toBe(true);
  });

  it("交集与不相交", () => {
    expect(intersectBoxes(CANVAS, AREA)).toEqual({ x: 200, y: 100, width: 1400, height: 800 });
    expect(
      intersectBoxes({ x: 0, y: 0, width: 5, height: 5 }, { x: 6, y: 6, width: 5, height: 5 }),
    ).toBeNull();
  });

  it("夹进区域；区域比面板小时贴左上", () => {
    expect(clampIntoBox({ x: 1500, y: 0 }, SIZE, AREA)).toEqual({ x: 1200, y: 36 });
    expect(clampIntoBox({ x: 50, y: 50 }, SIZE, { x: 10, y: 20, width: 100, height: 100 })).toEqual(
      {
        x: 10,
        y: 20,
      },
    );
  });

  it("四角顺序：右上、左上、右下、左下", () => {
    expect(cornerCandidates(SIZE, CANVAS, 16)).toEqual([
      { x: 1184, y: 116 },
      { x: 216, y: 116 },
      { x: 1184, y: 384 },
      { x: 216, y: 384 },
    ]);
  });
});

describe("placeBuilderInitially 首次摆放", () => {
  it("没有浏览器：用默认位（视口右上、标题栏下方）", () => {
    expect(placeBuilderInitially(SIZE, PREFERRED, layout([]), SPACING)).toEqual({
      position: PREFERRED,
      fits: true,
    });
  });

  it("浏览器占右半边：跳过右上，落到画布左上", () => {
    const browser = { x: 900, y: 36, width: 700, height: 864 };
    const result = placeBuilderInitially(SIZE, PREFERRED, layout([browser]), SPACING);
    expect(result).toEqual({ position: { x: 216, y: 116 }, fits: true });
  });

  it("浏览器占右上一块：右上不行时依次试，落到右下", () => {
    const browser = { x: 1000, y: 36, width: 600, height: 300 };
    const narrowCanvas = { x: 1000, y: 100, width: 600, height: 800 };
    const result = placeBuilderInitially(SIZE, PREFERRED, layout([browser], narrowCanvas), SPACING);
    expect(result.fits).toBe(true);
    expect(result.position).toEqual({ x: 1184, y: 384 });
    expect(overlapsAny(result.position, [browser])).toBe(false);
  });

  it("浏览器占满：fits=false，位置取默认位", () => {
    const browser = { ...AREA };
    expect(placeBuilderInitially(SIZE, PREFERRED, layout([browser]), SPACING)).toEqual({
      position: PREFERRED,
      fits: false,
    });
  });
});

describe("snapBuilderAwayFromBrowsers 吸附", () => {
  const browser = { x: 900, y: 36, width: 700, height: 864 };

  it("不相交就不动", () => {
    const at = { x: 300, y: 200 };
    expect(snapBuilderAwayFromBrowsers(at, SIZE, layout([browser]), SPACING)).toEqual({
      position: at,
      fits: true,
    });
  });

  it("压到浏览器左缘：吸附到最近的左侧外沿，y 不变", () => {
    const result = snapBuilderAwayFromBrowsers(
      { x: 700, y: 200 },
      SIZE,
      layout([browser]),
      SPACING,
    );
    expect(result).toEqual({ position: { x: 900 - 400 - 8, y: 200 }, fits: true });
  });

  it("两块浏览器夹着：选不和任何一块相交的最近位置", () => {
    const left = { x: 0, y: 36, width: 500, height: 864 };
    const right = { x: 1100, y: 36, width: 500, height: 864 };
    const result = snapBuilderAwayFromBrowsers(
      { x: 450, y: 200 },
      SIZE,
      layout([left, right]),
      SPACING,
    );
    expect(result.fits).toBe(true);
    expect(overlapsAny(result.position, [left, right])).toBe(false);
    expect(result.position).toEqual({ x: 508, y: 200 });
  });

  it("浏览器占满或窗口比面板窄：fits=false，原地不动", () => {
    const at = { x: 300, y: 200 };
    expect(snapBuilderAwayFromBrowsers(at, SIZE, layout([{ ...AREA }]), SPACING)).toEqual({
      position: at,
      fits: false,
    });
    const tinyArea = { x: 0, y: 36, width: 300, height: 400 };
    const tiny = {
      area: tinyArea,
      canvas: null,
      obstacles: [{ x: 0, y: 36, width: 150, height: 400 }],
    };
    expect(snapBuilderAwayFromBrowsers({ x: 0, y: 36 }, SIZE, tiny, SPACING).fits).toBe(false);
  });

  it("先夹进可停放区再判断（窗口缩小后跑出去的位置）", () => {
    const result = snapBuilderAwayFromBrowsers({ x: 5000, y: 5000 }, SIZE, layout([]), SPACING);
    expect(result).toEqual({ position: { x: 1200, y: 400 }, fits: true });
  });
});

describe("resolveBuilderPlacement / sameAvoidLayout", () => {
  it("null 走首次摆放，有值走吸附", () => {
    const browser = { x: 900, y: 36, width: 700, height: 864 };
    expect(
      resolveBuilderPlacement(null, PREFERRED, SIZE, layout([browser]), SPACING).position,
    ).toEqual({
      x: 216,
      y: 116,
    });
    expect(
      resolveBuilderPlacement({ x: 700, y: 200 }, PREFERRED, SIZE, layout([browser]), SPACING)
        .position,
    ).toEqual({ x: 492, y: 200 });
  });

  it("布局比较逐字段", () => {
    const a = layout([{ x: 1, y: 2, width: 3, height: 4 }]);
    expect(sameAvoidLayout(null, a)).toBe(false);
    expect(sameAvoidLayout(a, layout([{ x: 1, y: 2, width: 3, height: 4 }]))).toBe(true);
    expect(sameAvoidLayout(a, layout([{ x: 1, y: 2, width: 3, height: 5 }]))).toBe(false);
    expect(sameAvoidLayout(a, layout([]))).toBe(false);
    expect(sameAvoidLayout(layout([], null), layout([], null))).toBe(true);
  });
});
