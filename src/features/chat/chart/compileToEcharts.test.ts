import { describe, expect, it } from "vitest";
import type { ChartPalette } from "./chartRenderer";
import { compileToEcharts, type EchartsOption } from "./compileToEcharts";
import { validateChartSpec } from "./validateChartSpec";

const PALETTE: ChartPalette = {
  text: "t",
  muted: "m",
  line: "l",
  surface: "s",
  series: ["c1", "c2"],
  heatLow: "lo",
  heatHigh: "hi",
};

const ALLOWED_TOP_KEYS = new Set([
  "animation",
  "backgroundColor",
  "color",
  "textStyle",
  "aria",
  "title",
  "legend",
  "grid",
  "tooltip",
  "xAxis",
  "yAxis",
  "visualMap",
  "series",
]);
const FORBIDDEN_KEYS = new Set([
  "formatter",
  "link",
  "sublink",
  "dataset",
  "transform",
  "toolbox",
  "dataView",
  "dataZoom",
]);

function compile(input: unknown): EchartsOption {
  const result = validateChartSpec(input);
  if (!result.ok) throw new Error(result.reason);
  return compileToEcharts(result.spec, PALETTE);
}

/** 深度遍历：不允许函数、禁用键，字符串里不许出现 image://。 */
function assertSafe(value: unknown, path = "option"): void {
  expect(typeof value, path).not.toBe("function");
  if (typeof value === "string") expect(value, path).not.toMatch(/image:\/\//i);
  if (Array.isArray(value)) value.forEach((item, i) => assertSafe(item, `${path}[${i}]`));
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      expect(FORBIDDEN_KEYS.has(key), `${path}.${key}`).toBe(false);
      assertSafe(child, `${path}.${key}`);
    }
  }
}

const SPECS = {
  bar: {
    v: 1,
    type: "bar",
    title: "T",
    columns: ["k", "a", "b"],
    rows: [
      ["x", 1, 2],
      ["y", 3, null],
    ],
    x: "k",
    y: ["a", "b"],
  },
  stacked: {
    v: 1,
    type: "line",
    stack: true,
    columns: ["k", "g", "n"],
    rows: [
      ["x", "A", 1],
      ["y", "B", 2],
    ],
    x: "k",
    y: "n",
    series: "g",
  },
  pie: {
    v: 1,
    type: "pie",
    columns: ["k", "n"],
    rows: [
      ["a", 1],
      ["b", 2],
    ],
    x: "k",
    y: "n",
  },
  scatter: {
    v: 1,
    type: "scatter",
    unit: "kg",
    columns: ["w", "h"],
    rows: [
      [1, 2],
      [3, null],
    ],
    x: "w",
    y: "h",
  },
  heatmap: {
    v: 1,
    type: "heatmap",
    columns: ["d", "t", "n"],
    rows: [
      ["周一", "上午", 3],
      ["周二", "下午", 5],
    ],
    x: "d",
    y: "t",
    value: "n",
  },
};

describe("compileToEcharts", () => {
  it.each(Object.entries(SPECS))(
    "%s：只输出白名单键、无函数与禁用项、tooltip 为 richText",
    (_name, spec) => {
      const option = compile(spec);
      for (const key of Object.keys(option)) expect(ALLOWED_TOP_KEYS.has(key), key).toBe(true);
      expect(option.tooltip).toMatchObject({ renderMode: "richText" });
      assertSafe(option);
      expect(JSON.parse(JSON.stringify(option))).toEqual(option);
    },
  );

  it("柱状宽表：类别轴 + 每个 y 一条系列，缺值为 null", () => {
    const option = compile(SPECS.bar);
    expect(option.xAxis).toMatchObject({ type: "category", data: ["x", "y"] });
    expect(option.series).toEqual([
      { type: "bar", name: "a", data: [1, 3] },
      { type: "bar", name: "b", data: [2, null] },
    ]);
    expect(option.color).toEqual(["c1", "c2"]);
  });

  it("堆叠折线：按 series 分组、带 stack 与面积", () => {
    const series = compile(SPECS.stacked).series as Record<string, unknown>[];
    expect(series.map((s) => [s.name, s.data, s.stack, Boolean(s.areaStyle)])).toEqual([
      ["A", [1, null], "total", true],
      ["B", [null, 2], "total", true],
    ]);
  });

  it("散点跳过空值点；热力图按类别下标编码并给出色阶", () => {
    expect((compile(SPECS.scatter).series as { data: unknown }[])[0].data).toEqual([[1, 2]]);
    const heat = compile(SPECS.heatmap);
    expect((heat.series as { data: unknown }[])[0].data).toEqual([
      [0, 0, 3],
      [1, 1, 5],
    ]);
    expect(heat.visualMap).toMatchObject({ min: 3, max: 5, inRange: { color: ["lo", "hi"] } });
  });
});
