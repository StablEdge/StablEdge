import { describe, expect, it } from "vitest";
import { buildChartLayout } from "../render/pptxChartLayout";
import type { PptxChartShape } from "../model/pptxChart";

function pie(values: number[], opts: Partial<PptxChartShape> = {}): PptxChartShape {
  return {
    shapeId: "1",
    name: "c",
    xEmu: 0,
    yEmu: 0,
    cxEmu: null,
    cyEmu: null,
    kind: "pie",
    barDir: null,
    holePct: 0,
    categories: values.map((_, i) => `C${i}`),
    series: [
      {
        name: null,
        colorHex: null,
        points: values.map((v, i) => ({ cat: `C${i}`, value: v, colorHex: null })),
      },
    ],
    palette: ["#111111", "#222222", "#333333"],
    title: null,
    legendPos: "b",
    showValue: false,
    showPercent: true,
    dataFontPx: 16,
    legendFontPx: 18,
    dataColor: "#223344",
    legendColor: "#556677",
    titleColor: "#101010",
    titleFontPx: 16,
    gridColor: null,
    ...opts,
  };
}

function bar(matrix: number[][], opts: Partial<PptxChartShape> = {}): PptxChartShape {
  const cats = matrix[0].map((_, i) => `Q${i}`);
  return {
    shapeId: "1",
    name: "c",
    xEmu: 0,
    yEmu: 0,
    cxEmu: null,
    cyEmu: null,
    kind: "bar",
    barDir: "col",
    holePct: 0,
    categories: cats,
    series: matrix.map((row, s) => ({
      name: `S${s}`,
      colorHex: null,
      points: row.map((v, i) => ({ cat: cats[i], value: v, colorHex: null })),
    })),
    palette: ["#111111", "#222222"],
    title: null,
    legendPos: "r",
    showValue: false,
    showPercent: false,
    dataFontPx: 16,
    legendFontPx: 18,
    dataColor: "#223344",
    legendColor: "#556677",
    titleColor: "#101010",
    titleFontPx: 16,
    gridColor: "#cccccc",
    ...opts,
  };
}

const W = 400;
const H = 300;

describe("buildChartLayout · pie", () => {
  it("按值占比生成扇区 + 百分比标签 + 图例", () => {
    const { ops } = buildChartLayout(pie([30, 70]), W, H);
    expect(ops.filter((o) => o.kind === "path")).toHaveLength(2);
    const labels = ops.filter((o) => o.kind === "text").map((o) => (o as { text: string }).text);
    expect(labels).toContain("30.0%");
    expect(labels).toContain("70.0%");
    expect(ops.filter((o) => o.kind === "rect")).toHaveLength(2); // legend swatches
  });

  it("标签/图例/标题颜色与标题字号取 shape 字段", () => {
    const { ops } = buildChartLayout(
      pie([30, 70], {
        title: "T",
        dataColor: "#111222",
        legendColor: "#333444",
        titleColor: "#555666",
        titleFontPx: 22,
      }),
      W,
      H,
    );
    const pieLabel = ops.find((o) => o.kind === "text" && o.text.includes("%"));
    expect(pieLabel && "fill" in pieLabel ? pieLabel.fill : "").toBe("#111222");
    const legendLabel = ops.find((o) => o.kind === "text" && o.text.startsWith("C"));
    expect(legendLabel && "fill" in legendLabel ? legendLabel.fill : "").toBe("#333444");
    const title = ops.find((o) => o.kind === "text" && o.text === "T");
    expect(title && "fill" in title ? title.fill : "").toBe("#555666");
    expect(title && "size" in title ? title.size : 0).toBe(22);
  });

  it("单一扇区用 circle，不产生 path", () => {
    const { ops } = buildChartLayout(pie([5]), W, H);
    expect(ops.some((o) => o.kind === "circle")).toBe(true);
    expect(ops.some((o) => o.kind === "path")).toBe(false);
  });

  it("全 0 数据不抛错且无扇区", () => {
    const { ops } = buildChartLayout(pie([0, 0]), W, H);
    expect(ops.some((o) => o.kind === "path" || o.kind === "circle")).toBe(false);
  });

  it("环形图：扇区用环形 path、不退化为整圆", () => {
    const { ops } = buildChartLayout(pie([30, 70], { holePct: 50 }), W, H);
    expect(ops.some((o) => o.kind === "circle")).toBe(false);
    const paths = ops.filter(
      (o): o is { kind: "path"; d: string; fill: string } => o.kind === "path",
    );
    expect(paths).toHaveLength(2);
    // 环形扇区路径含内外两段弧（两个 A 指令）。
    expect((paths[0].d.match(/A/g) ?? []).length).toBe(2);
  });

  it("环形图单一 100% 扇区：拆成两段半环 path", () => {
    const { ops } = buildChartLayout(pie([5], { holePct: 40 }), W, H);
    expect(ops.some((o) => o.kind === "circle")).toBe(false);
    expect(ops.filter((o) => o.kind === "path")).toHaveLength(2);
  });
});

describe("buildChartLayout · bar", () => {
  it("簇状：rect 数 = 类别×系列，含基线与图例", () => {
    const { ops } = buildChartLayout(
      bar([
        [5, 9],
        [3, 7],
      ]),
      W,
      H,
    );
    const rects = ops.filter((o) => o.kind === "rect");
    // 4 根柱 + 2 图例色块
    expect(rects).toHaveLength(6);
    expect(ops.some((o) => o.kind === "line")).toBe(true);
  });

  it("更大的值产生更高的柱（col 方向）", () => {
    const { ops } = buildChartLayout(bar([[10, 1]]), W, H);
    const rects = ops.filter(
      (o): o is { kind: "rect"; x: number; y: number; w: number; h: number; fill: string } =>
        o.kind === "rect",
    );
    const bars = rects.slice(0, 2);
    expect(bars[0].h).toBeGreaterThan(bars[1].h);
  });

  it("全 0 不产生 NaN 高度", () => {
    const { ops } = buildChartLayout(bar([[0, 0]]), W, H);
    const rects = ops.filter(
      (o): o is { kind: "rect"; x: number; y: number; w: number; h: number; fill: string } =>
        o.kind === "rect",
    );
    for (const r of rects) expect(Number.isNaN(r.h)).toBe(false);
  });

  it("值轴：生成网格线与刻度数字", () => {
    const { ops } = buildChartLayout(bar([[5, 9]]), W, H);
    expect(ops.filter((o) => o.kind === "line").length).toBeGreaterThanOrEqual(2);
    const texts = ops.flatMap((o) => (o.kind === "text" ? [o.text] : []));
    // niceMax(9) → 步进 5，刻度含 "0" 与 "10"
    expect(texts).toContain("0");
    expect(texts).toContain("10");
  });

  it("网格线颜色取 shape.gridColor，且为 null 时不绘制线", () => {
    const withGrid = buildChartLayout(bar([[5, 9]], { gridColor: "#12ab34" }), W, H).ops;
    const gridLine = withGrid.find((o) => o.kind === "line");
    expect(gridLine && "stroke" in gridLine ? gridLine.stroke : "").toBe("#12ab34");

    const noGrid = buildChartLayout(bar([[5, 9]], { gridColor: null }), W, H).ops;
    expect(noGrid.some((o) => o.kind === "line")).toBe(false);
  });
});
