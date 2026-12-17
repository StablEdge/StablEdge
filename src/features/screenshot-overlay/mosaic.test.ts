import { describe, expect, it } from "vitest";
import {
  blockAverageColor,
  mosaicCells,
  mosaicRectCells,
  rectBlockKeys,
  sampleStroke,
  strokeBlockKeys,
  type MosaicColorCache,
  type PixelSource,
} from "./mosaic";

/** width × height 的 RGBA 图，每个像素由 `pick(x, y)` 给出 RGB。 */
function image(
  width: number,
  height: number,
  pick: (x: number, y: number) => [number, number, number],
): PixelSource {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pick(x, y);
      const offset = (y * width + x) * 4;
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = 255;
    }
  }
  return { data, width, height };
}

describe("格子平均色", () => {
  it("按格取 RGB 平均值", () => {
    // 左半黑、右半白：第 0 格（x 0..3）一半黑一半白。
    const src = image(8, 4, (x) => (x < 2 ? [0, 0, 0] : [255, 255, 255]));
    expect(blockAverageColor(src, 0, 0, 4)).toBe("rgb(128, 128, 128)");
    expect(blockAverageColor(src, 1, 0, 4)).toBe("rgb(255, 255, 255)");
  });

  it("屏边不足一格时只算屏内部分", () => {
    const src = image(5, 5, (x) => (x === 4 ? [10, 20, 30] : [0, 0, 0]));
    expect(blockAverageColor(src, 1, 0, 4)).toBe("rgb(10, 20, 30)");
  });
});

describe("画笔盖到的格子", () => {
  const bounds = { width: 120, height: 120 };

  it("格子按整屏网格对齐，不跟落点走", () => {
    // 格子中心落一笔、半径小于半格：只盖这一格。
    expect(strokeBlockKeys([{ x: 18, y: 18 }], 4, 12, bounds)).toEqual([10 + 1]);
  });

  it("画笔压到格子边时把相邻格子都算上", () => {
    const keys = strokeBlockKeys([{ x: 24, y: 6 }], 4, 12, bounds);
    expect(keys.sort((a, b) => a - b)).toEqual([1, 2]);
  });

  it("沿折线插值，中间经过的格子不漏", () => {
    const keys = strokeBlockKeys(
      [
        { x: 6, y: 6 },
        { x: 66, y: 6 },
      ],
      2,
      12,
      bounds,
    );
    expect(keys).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("出屏的部分不算", () => {
    expect(strokeBlockKeys([{ x: 0, y: 0 }], 4, 12, bounds)).toEqual([0]);
  });

  it("折线采样包含首尾，步长不超过给定值", () => {
    const samples = sampleStroke(
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      4,
    );
    expect(samples[0]).toEqual({ x: 0, y: 0 });
    expect(samples[samples.length - 1]).toEqual({ x: 10, y: 0 });
    expect(samples).toHaveLength(4);
  });
});

describe("马赛克格子", () => {
  it("给出格子位置、尺寸与平均色；屏边格子截短", () => {
    const src = image(30, 30, () => [40, 50, 60]);
    const cells = mosaicCells(src, [{ x: 29, y: 29 }], 2, 12);
    expect(cells).toEqual([{ x: 24, y: 24, width: 6, height: 6, color: "rgb(40, 50, 60)" }]);
  });

  it("同一格子的颜色只算一次", () => {
    const src = image(24, 24, () => [1, 2, 3]);
    const cache: MosaicColorCache = new Map();
    mosaicCells(src, [{ x: 6, y: 6 }], 2, 12, cache);
    expect(cache.size).toBe(1);
    cache.set(0, "rgb(9, 9, 9)");
    expect(mosaicCells(src, [{ x: 6, y: 6 }], 2, 12, cache)[0].color).toBe("rgb(9, 9, 9)");
  });
});

describe("框选马赛克的格子", () => {
  const bounds = { width: 120, height: 120 };

  it("盖到矩形碰到的全部整屏网格格子，按行先序", () => {
    // x 10..30、y 0..13：列 0..2、行 0..1；一行 10 列。
    expect(rectBlockKeys({ x: 10, y: 0, width: 20, height: 13 }, 12, bounds)).toEqual([
      0, 1, 2, 10, 11, 12,
    ]);
  });

  it("正好压在格线上的右边、下边不多吃一格；出屏部分不算；空矩形没有格子", () => {
    expect(rectBlockKeys({ x: 0, y: 0, width: 24, height: 12 }, 12, bounds)).toEqual([0, 1]);
    expect(rectBlockKeys({ x: 110, y: 110, width: 50, height: 50 }, 12, bounds)).toEqual([99]);
    expect(rectBlockKeys({ x: 5, y: 5, width: 0, height: 9 }, 12, bounds)).toEqual([]);
  });

  it("格子带平均色，屏边格子截短", () => {
    const src = image(30, 30, () => [7, 8, 9]);
    expect(mosaicRectCells(src, { x: 20, y: 20, width: 10, height: 10 }, 12)).toEqual([
      { x: 12, y: 12, width: 12, height: 12, color: "rgb(7, 8, 9)" },
      { x: 24, y: 12, width: 6, height: 12, color: "rgb(7, 8, 9)" },
      { x: 12, y: 24, width: 12, height: 6, color: "rgb(7, 8, 9)" },
      { x: 24, y: 24, width: 6, height: 6, color: "rgb(7, 8, 9)" },
    ]);
  });
});
