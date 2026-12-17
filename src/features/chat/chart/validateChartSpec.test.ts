import { describe, expect, it } from "vitest";
import {
  CHART_ERROR,
  CHART_MAX_POINTS,
  CHART_MAX_ROWS,
  CHART_MAX_SERIES,
  CHART_TEXT_MAX_CHARS,
  CHART_TITLE_MAX_CHARS,
} from "./constants";
import { validateChartSpec } from "./validateChartSpec";

const bar = () => ({
  v: 1,
  type: "bar",
  title: "季度营收",
  unit: "万元",
  columns: ["季度", "华东", "华南"],
  rows: [
    ["Q1", 120, 95],
    ["Q2", 138, 101],
  ],
  x: "季度",
  y: ["华东", "华南"],
});

function codeOf(input: unknown) {
  const result = validateChartSpec(input);
  return result.ok ? "ok" : result.code;
}

describe("validateChartSpec 通过", () => {
  it("宽表柱状图：规范化 columns、推断列类型、stack 缺省为 false", () => {
    const result = validateChartSpec(bar());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.spec.columns.map((c) => [c.key, c.type])).toEqual([
      ["季度", "string"],
      ["华东", "number"],
      ["华南", "number"],
    ]);
    expect(result.spec.stack).toBe(false);
  });

  it("对象数组行、单个 y 字符串、series 长表、堆叠折线", () => {
    const result = validateChartSpec({
      v: 1,
      type: "line",
      stack: true,
      columns: [{ key: "month", label: "月份", type: "time" }, "region", "sales"],
      rows: [
        { month: "2026-01", region: "东", sales: 3 },
        { month: "2026-01", region: "西", sales: -2 },
      ],
      x: "month",
      y: "sales",
      series: "region",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.spec.rows[1]).toEqual(["2026-01", "西", -2]);
  });

  it("饼图、散点、热力图", () => {
    const pie = { v: 1, type: "pie", columns: ["k", "n"], rows: [["a", 1]], x: "k", y: "n" };
    const scatter = { v: 1, type: "scatter", columns: ["a", "b"], rows: [[1, 2]], x: "a", y: "b" };
    const heatmap = {
      v: 1,
      type: "heatmap",
      columns: ["d", "h", "n"],
      rows: [["周一", "上午", 3]],
      x: "d",
      y: "h",
      value: "n",
    };
    expect([pie, scatter, heatmap].map(codeOf)).toEqual(["ok", "ok", "ok"]);
  });
});

describe("validateChartSpec 拒绝", () => {
  it("函数值（直接传对象时）", () => {
    expect(codeOf({ ...bar(), title: () => "x" })).toBe(CHART_ERROR.FUNCTION_VALUE);
    expect(codeOf({ ...bar(), rows: [["Q1", () => 1, 2]] })).toBe(CHART_ERROR.FUNCTION_VALUE);
  });

  it("函数源码与脚本字符串", () => {
    expect(codeOf({ ...bar(), title: "function () { alert(1) }" })).toBe(
      CHART_ERROR.FUNCTION_VALUE,
    );
    expect(codeOf({ ...bar(), title: "(p) => p.name" })).toBe(CHART_ERROR.FUNCTION_VALUE);
    expect(codeOf({ ...bar(), title: "<img src=x onerror=alert(1)>" })).toBe(
      CHART_ERROR.UNSAFE_CONTENT,
    );
    expect(codeOf({ ...bar(), rows: [["javascript:alert(1)", 1, 2]] })).toBe(
      CHART_ERROR.UNSAFE_CONTENT,
    );
    expect(codeOf({ ...bar(), unit: "image://x.png" })).toBe(CHART_ERROR.UNSAFE_CONTENT);
  });

  it("远程 URL", () => {
    expect(codeOf({ ...bar(), title: "https://evil.example/data.json" })).toBe(
      CHART_ERROR.REMOTE_URL,
    );
    expect(codeOf({ ...bar(), rows: [["//cdn.example/x", 1, 2]] })).toBe(CHART_ERROR.REMOTE_URL);
  });

  it("未知字段：顶层、列对象、对象行，以及图表库原生字段", () => {
    expect(codeOf({ ...bar(), data: { url: "a.json" } })).toBe(CHART_ERROR.UNKNOWN_KEY);
    expect(codeOf({ ...bar(), tooltip: { formatter: "{b}" } })).toBe(CHART_ERROR.UNKNOWN_KEY);
    expect(codeOf({ ...bar(), columns: [{ key: "季度", link: "x" }, "华东", "华南"] })).toBe(
      CHART_ERROR.UNKNOWN_KEY,
    );
    expect(codeOf({ ...bar(), rows: [{ 季度: "Q1", 华东: 1, 华南: 2, extra: 1 }] })).toBe(
      CHART_ERROR.UNKNOWN_KEY,
    );
    expect(codeOf(JSON.parse('{"v":1,"__proto__":{"x":1}}'))).toBe(CHART_ERROR.UNKNOWN_KEY);
  });

  it("超限：行数、系列数、数据点、字符串长度", () => {
    const manyRows = Array.from({ length: CHART_MAX_ROWS + 1 }, (_, i) => [`r${i}`, i, i]);
    expect(codeOf({ ...bar(), rows: manyRows })).toBe(CHART_ERROR.TOO_LARGE);
    const keys = Array.from({ length: CHART_MAX_SERIES + 1 }, (_, i) => `s${i}`);
    expect(
      codeOf({
        ...bar(),
        columns: ["k", ...keys],
        rows: [["a", ...keys.map(() => 1)]],
        x: "k",
        y: keys,
      }),
    ).toBe(CHART_ERROR.TOO_LARGE);
    // 每列都不超行数上限，但行数 × 系列数超过数据点上限。
    const ys = ["a", "b", "c", "d", "e"];
    expect(CHART_MAX_ROWS * ys.length).toBeGreaterThan(CHART_MAX_POINTS);
    const rows = Array.from({ length: CHART_MAX_ROWS }, (_, i) => [`r${i}`, 1, 2, 3, 4, 5]);
    expect(codeOf({ ...bar(), columns: ["k", ...ys], rows, x: "k", y: ys })).toBe(
      CHART_ERROR.TOO_LARGE,
    );
    expect(codeOf({ ...bar(), title: "长".repeat(CHART_TITLE_MAX_CHARS + 1) })).toBe(
      CHART_ERROR.TOO_LARGE,
    );
    expect(codeOf({ ...bar(), rows: [["长".repeat(CHART_TEXT_MAX_CHARS + 1), 1, 2]] })).toBe(
      CHART_ERROR.TOO_LARGE,
    );
  });

  it("版本、类型、非有限数值、字段引用与图类型约束", () => {
    expect(codeOf({ ...bar(), v: undefined })).toBe(CHART_ERROR.VERSION);
    expect(codeOf({ ...bar(), v: 2 })).toBe(CHART_ERROR.VERSION);
    expect(codeOf({ ...bar(), type: "sankey" })).toBe(CHART_ERROR.INVALID_FIELD);
    expect(codeOf({ ...bar(), rows: [["Q1", Infinity, 1]] })).toBe(CHART_ERROR.INVALID_FIELD);
    expect(codeOf({ ...bar(), rows: [["Q1", 1]] })).toBe(CHART_ERROR.INVALID_FIELD);
    expect(codeOf({ ...bar(), y: ["不存在"] })).toBe(CHART_ERROR.INVALID_FIELD);
    expect(codeOf({ ...bar(), y: ["季度"] })).toBe(CHART_ERROR.INVALID_FIELD);
    expect(codeOf({ ...bar(), type: "pie" })).toBe(CHART_ERROR.INVALID_FIELD);
    expect(codeOf({ ...bar(), type: "heatmap", y: "华东" })).toBe(CHART_ERROR.INVALID_FIELD);
    expect(codeOf({ ...bar(), type: "scatter", stack: true })).toBe(CHART_ERROR.INVALID_FIELD);
    expect(codeOf({ ...bar(), stack: "yes" })).toBe(CHART_ERROR.INVALID_FIELD);
    expect(codeOf([bar()])).toBe(CHART_ERROR.NOT_OBJECT);
  });
});
