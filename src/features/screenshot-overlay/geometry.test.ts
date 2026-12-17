import { describe, expect, it } from "vitest";
import {
  clampPoint,
  hitHandle,
  moveRect,
  normalizeRect,
  placeSizeLabel,
  placeToolbar,
  pointInRect,
  rectToCss,
  resizeRect,
  toPhysicalPoint,
} from "./geometry";

const SCREEN = { width: 1920, height: 1080 };
const RECT = { x: 100, y: 100, width: 200, height: 100 };

describe("坐标换算", () => {
  it("CSS 坐标乘缩放后取整，并夹在屏内", () => {
    expect(toPhysicalPoint(10.3, 20.7, 1.5, SCREEN)).toEqual({ x: 15, y: 31 });
    expect(toPhysicalPoint(-5, 2000, 1, SCREEN)).toEqual({ x: 0, y: 1080 });
    expect(clampPoint({ x: 2500, y: -1 }, SCREEN)).toEqual({ x: 1920, y: 0 });
  });

  it("物理像素矩形按缩放换回 CSS 像素", () => {
    expect(rectToCss({ x: 150, y: 300, width: 600, height: 330 }, 1.5)).toEqual({
      x: 100,
      y: 200,
      width: 400,
      height: 220,
    });
  });
});

describe("选区归一化", () => {
  it("任意两个对角点都得到左上角 + 非负宽高", () => {
    expect(normalizeRect({ x: 300, y: 50 }, { x: 100, y: 150 })).toEqual({
      x: 100,
      y: 50,
      width: 200,
      height: 100,
    });
  });

  it("点在边上也算在选区内", () => {
    expect(pointInRect(RECT, { x: 300, y: 200 })).toBe(true);
    expect(pointInRect(RECT, { x: 301, y: 150 })).toBe(false);
  });
});

describe("手柄命中", () => {
  it("命中 8 个手柄，偏离超过容差就不算", () => {
    expect(hitHandle(RECT, { x: 102, y: 98 }, 6)).toBe("nw");
    expect(hitHandle(RECT, { x: 200, y: 100 }, 6)).toBe("n");
    expect(hitHandle(RECT, { x: 300, y: 100 }, 6)).toBe("ne");
    expect(hitHandle(RECT, { x: 300, y: 150 }, 6)).toBe("e");
    expect(hitHandle(RECT, { x: 300, y: 200 }, 6)).toBe("se");
    expect(hitHandle(RECT, { x: 200, y: 200 }, 6)).toBe("s");
    expect(hitHandle(RECT, { x: 100, y: 200 }, 6)).toBe("sw");
    expect(hitHandle(RECT, { x: 100, y: 150 }, 6)).toBe("w");
    expect(hitHandle(RECT, { x: 150, y: 150 }, 6)).toBeNull();
    expect(hitHandle(RECT, { x: 108, y: 100 }, 6)).toBeNull();
  });

  it("选区很小时角上的手柄优先", () => {
    const tiny = { x: 0, y: 0, width: 4, height: 4 };
    expect(hitHandle(tiny, { x: 1, y: 1 }, 6)).toBe("nw");
  });
});

describe("手柄缩放与移动", () => {
  it("拖右下角改宽高，拖上边只改上沿", () => {
    expect(resizeRect(RECT, "se", { x: 400, y: 260 }, SCREEN)).toEqual({
      x: 100,
      y: 100,
      width: 300,
      height: 160,
    });
    expect(resizeRect(RECT, "n", { x: 999, y: 40 }, SCREEN)).toEqual({
      x: 100,
      y: 40,
      width: 200,
      height: 160,
    });
  });

  it("拖过对边时自动翻转，且不出屏", () => {
    expect(resizeRect(RECT, "w", { x: 350, y: 0 }, SCREEN)).toEqual({
      x: 300,
      y: 100,
      width: 50,
      height: 100,
    });
    expect(resizeRect(RECT, "se", { x: 5000, y: 5000 }, SCREEN)).toEqual({
      x: 100,
      y: 100,
      width: 1820,
      height: 980,
    });
  });

  it("整体移动不出屏", () => {
    expect(moveRect(RECT, 50, -20, SCREEN)).toEqual({ x: 150, y: 80, width: 200, height: 100 });
    expect(moveRect(RECT, -500, 5000, SCREEN)).toEqual({ x: 0, y: 980, width: 200, height: 100 });
  });
});

describe("工具条摆放", () => {
  const panel = { width: 300, height: 80 };
  const viewport = { width: 1280, height: 720 };

  it("默认贴在选区右下外侧，右边与选区对齐", () => {
    const pos = placeToolbar({ x: 100, y: 100, width: 400, height: 200 }, panel, viewport, 8);
    expect(pos).toEqual({ x: 200, y: 308, placement: "below" });
  });

  it("下方放不下翻到上方", () => {
    const pos = placeToolbar({ x: 100, y: 300, width: 400, height: 380 }, panel, viewport, 8);
    expect(pos).toEqual({ x: 200, y: 212, placement: "above" });
  });

  it("上下都放不下放进选区内右下角", () => {
    const pos = placeToolbar({ x: 0, y: 0, width: 1280, height: 720 }, panel, viewport, 8);
    expect(pos).toEqual({ x: 972, y: 632, placement: "inside" });
  });

  it("选区太靠左时工具条不出屏", () => {
    const pos = placeToolbar({ x: 0, y: 100, width: 100, height: 100 }, panel, viewport, 8);
    expect(pos.x).toBe(0);
  });
});

describe("尺寸标签摆放", () => {
  it("在选区左上角外侧；顶上放不下时放进选区里", () => {
    const label = { width: 80, height: 18 };
    expect(placeSizeLabel({ x: 60, y: 70, width: 10, height: 10 }, label, 4)).toEqual({
      x: 60,
      y: 48,
    });
    expect(placeSizeLabel({ x: 60, y: 10, width: 10, height: 10 }, label, 4)).toEqual({
      x: 60,
      y: 14,
    });
  });
});
