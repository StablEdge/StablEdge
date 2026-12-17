import { describe, expect, it } from "vitest";
import { chartTextForSurface, degradeChartFences } from "./chartFallbackText";
import { chartSpecToMarkdownTable, chartSpecToTable, tableToCsv } from "./chartTable";
import { chartCsv } from "./chartExport";
import { clearChartParseCacheForTest, parseChartSource } from "./parseChartSource";
import { CHART_ERROR } from "./constants";
import { validateChartSpec } from "./validateChartSpec";
import type { ChartSpec } from "./chartSpec";

const SPEC_JSON =
  '{"v":1,"type":"bar","title":"营收","unit":"万元","columns":["季度",{"key":"rev","label":"营收","unit":"万"}],"rows":[["Q1",1],["Q|2",-2]],"x":"季度","y":"rev"}';

function spec(): ChartSpec {
  const result = validateChartSpec(JSON.parse(SPEC_JSON));
  if (!result.ok) throw new Error(result.reason);
  return result.spec;
}

describe("chartSpecToMarkdownTable", () => {
  it("标题 + 单位 + GFM 表格，竖线转义", () => {
    expect(chartSpecToMarkdownTable(spec())).toBe(
      [
        "**营收** (万元)",
        "",
        "| 季度 | 营收 (万) |",
        "| --- | --- |",
        "| Q1 | 1 |",
        "| Q\\|2 | -2 |",
      ].join("\n"),
    );
  });
});

describe("CSV", () => {
  it("由 spec 生成，带 BOM，表头含单位", () => {
    expect(chartCsv(spec())).toBe("\ufeff季度,营收 (万)\r\nQ1,1\r\nQ|2,-2");
  });

  it("公式注入防护：= + - @ 开头的文本前补 '，负数不动", () => {
    const csv = tableToCsv({
      header: ["a", "=b"],
      rows: [
        ["=SUM(A1)", -3],
        ["+1", "@x"],
        ["-cmd", 'he said "hi", ok'],
      ],
    });
    expect(csv).toBe(
      ["a,'=b", "'=SUM(A1),-3", "'+1,'@x", `'-cmd,"he said ""hi"", ok"`].join("\r\n"),
    );
  });

  it("表格视图与 CSV 共用同一份数据", () => {
    expect(chartSpecToTable(spec()).rows).toEqual(spec().rows);
  });
});

describe("parseChartSource", () => {
  it("同一原文只解析一次（命中缓存返回同一对象）", () => {
    clearChartParseCacheForTest();
    expect(parseChartSource(SPEC_JSON)).toBe(parseChartSource(SPEC_JSON));
  });

  it("非安全类失败时从原始 JSON 捞出表格", () => {
    const parsed = parseChartSource('{"v":1,"type":"sankey","columns":["a","b"],"rows":[["x",1]]}');
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.code).toBe(CHART_ERROR.INVALID_FIELD);
    expect(parsed.fallback).toEqual({ header: ["a", "b"], rows: [["x", 1]] });
  });

  it("带脚本的 spec 被拒绝，且不退回表格", () => {
    const parsed = parseChartSource(
      '{"v":1,"type":"bar","columns":["a","b"],"rows":[["<script>alert(1)</script>",1]],"x":"a","y":"b"}',
    );
    expect(parsed).toMatchObject({ ok: false, code: CHART_ERROR.UNSAFE_CONTENT, fallback: null });
  });

  it("JSON 不合法时没有表格可退", () => {
    expect(parseChartSource("{oops")).toMatchObject({ ok: false, code: CHART_ERROR.INVALID_JSON });
  });
});

describe("degradeChartFences（手机 / 远端降级）", () => {
  const block = "```stabledge-chart\n" + SPEC_JSON + "\n```";

  it("闭合的图表块换成表格，其它文字不动", () => {
    const out = degradeChartFences(`结论如下：\n\n${block}\n\n以上。`);
    expect(out).toContain("| 季度 | 营收 (万) |");
    expect(out).not.toContain("stabledge-chart");
    expect(out.startsWith("结论如下：\n\n**营收**")).toBe(true);
    expect(out.endsWith("\n\n以上。")).toBe(true);
  });

  it("未闭合的围栏原样保留；没有图表块时返回原字符串", () => {
    const open = '前文\n```stabledge-chart\n{"v":1';
    expect(degradeChartFences(open)).toBe(open);
    const plain = "```ts\nconst a = 1;\n```";
    expect(degradeChartFences(plain)).toBe(plain);
  });

  it("被拒绝的块保留为原代码块", () => {
    const bad = '```stabledge-chart\n{"v":1,"title":"javascript:x"}\n```';
    expect(degradeChartFences(bad)).toBe(bad);
  });

  it("按接收端能力降级：手机、远端都转表格", () => {
    expect(chartTextForSurface(block, "mobile")).not.toContain("```");
    expect(chartTextForSurface(block, "remote")).not.toContain("```");
  });
});
