import { describe, expect, it } from "vitest";

import { CF_KIND, parseCfRules, parseSqref, rangeStats, ruleOutcome, toNumber } from "./xlsx-cf-rules.mjs";

/** 单列 A 的假上下文：values[r] 是第 r 行（0 基）的文本。 */
function columnCtx(values, formulas = {}) {
  return {
    maxRow: values.length - 1,
    maxCol: 0,
    cellText: (r, c) => (c === 0 ? (values[r] ?? "") : ""),
    evalFormula: (formula) => formulas[formula] ?? "",
    evalShifted: (rule, index, r) => formulas[`${rule.formulas[index]}@${r}`] ?? "",
  };
}
const cf = (sqref, rules) => `<conditionalFormatting sqref="${sqref}">${rules}</conditionalFormatting>`;
const single = (xml) => parseCfRules(xml)[0];
const outcomeAt = (rule, ctx, r) => ruleOutcome(rule, rangeStats(rule, ctx), ctx.cellText(r, 0), r, 0, ctx);

describe("parseSqref / toNumber", () => {
  it("多段区域、单格、带 $，行列 0 基", () => {
    expect(parseSqref("$B$2:C4 E5")).toEqual([
      { r0: 1, r1: 3, c0: 1, c1: 2 },
      { r0: 4, r1: 4, c0: 4, c1: 4 },
    ]);
    expect(parseSqref("坏的 A1")).toEqual([{ r0: 0, r1: 0, c0: 0, c1: 0 }]);
  });

  it("空串、非数值给 null", () => {
    expect(toNumber("")).toBeNull();
    expect(toNumber(" ")).toBeNull();
    expect(toNumber("abc")).toBeNull();
    expect(toNumber("1.5")).toBe(1.5);
  });
});

describe("parseCfRules", () => {
  it("按 priority 升序；丢掉 iconSet、没 dxfId 的样式规则、无效区域", () => {
    const xml = [
      cf("A1:A5", '<cfRule type="cellIs" dxfId="0" priority="3" operator="greaterThan"><formula>5</formula></cfRule>'),
      cf("A1:A5", '<cfRule type="iconSet" priority="1"><iconSet><cfvo type="min"/></iconSet></cfRule>'),
      cf("A1:A5", '<cfRule type="expression" priority="4"><formula>TRUE</formula></cfRule>'),
      cf("坏", '<cfRule type="cellIs" dxfId="1" priority="0" operator="equal"><formula>1</formula></cfRule>'),
      cf("B2:B3", '<cfRule type="containsText" dxfId="2" priority="2" text="&amp;x" stopIfTrue="1"/>'),
    ].join("");
    const rules = parseCfRules(xml);
    expect(rules.map((rule) => rule.type)).toEqual(["containsText", "cellIs"]);
    expect(rules[0]).toMatchObject({ kind: CF_KIND.STYLE, dxf: 2, text: "&x", stopIfTrue: true, anchor: { r: 1, c: 1 } });
    expect(rules[1]).toMatchObject({ dxf: 0, operator: "greaterThan", formulas: ["5"] });
  });

  it("色阶颜色数和 cfvo 数对不上、颜色读不出时丢掉", () => {
    const bad = '<cfRule type="colorScale" priority="1"><colorScale><cfvo type="min"/><cfvo type="max"/><color theme="4"/><color rgb="FF00FF00"/></colorScale></cfRule>';
    expect(parseCfRules(cf("A1:A3", bad))).toEqual([]);
  });

  it("数据条没写颜色、长度时用 Excel 默认", () => {
    const rule = single(cf("A1:A3", '<cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/></dataBar></cfRule>'));
    expect(rule).toMatchObject({ kind: CF_KIND.BAR, color: "#638EC6", minLength: 10, maxLength: 90 });
  });
});

describe("样式类规则", () => {
  it("cellIs 用平移后的公式结果比较", () => {
    const rule = single(cf("A1:A3", '<cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>$B$1</formula></cfRule>'));
    const ctx = columnCtx(["3", "7", "5"], { "$B$1@0": "5", "$B$1@1": "5", "$B$1@2": "5" });
    expect([0, 1, 2].map((r) => outcomeAt(rule, ctx, r))).toEqual([null, { dxf: 0 }, null]);
  });

  it("expression 按公式结果真假", () => {
    const rule = single(cf("A1:A2", '<cfRule type="expression" dxfId="1" priority="1"><formula>$A1&gt;2</formula></cfRule>'));
    const ctx = columnCtx(["1", "3"], { "$A1>2@0": "FALSE", "$A1>2@1": "TRUE" });
    expect(outcomeAt(rule, ctx, 0)).toBeNull();
    expect(outcomeAt(rule, ctx, 1)).toEqual({ dxf: 1 });
  });

  it("前 N 项 / 后 N% ", () => {
    const values = ["10", "40", "20", "30", "x"];
    const top = single(cf("A1:A5", '<cfRule type="top10" dxfId="0" priority="1" rank="2"/>'));
    const ctx = columnCtx(values);
    expect(values.map((_v, r) => Boolean(outcomeAt(top, ctx, r)))).toEqual([false, true, false, true, false]);
    const bottom = single(cf("A1:A5", '<cfRule type="top10" dxfId="0" priority="1" rank="25" percent="1" bottom="1"/>'));
    expect(values.map((_v, r) => Boolean(outcomeAt(bottom, ctx, r)))).toEqual([true, false, false, false, false]);
  });

  it("高于平均 / 低于平均（含等于、标准差）", () => {
    const ctx = columnCtx(["1", "2", "3", "4", "5"]);
    const above = single(cf("A1:A5", '<cfRule type="aboveAverage" dxfId="0" priority="1"/>'));
    expect([0, 1, 2, 3, 4].map((r) => Boolean(outcomeAt(above, ctx, r)))).toEqual([false, false, false, true, true]);
    const belowEq = single(cf("A1:A5", '<cfRule type="aboveAverage" dxfId="0" priority="1" aboveAverage="0" equalAverage="1"/>'));
    expect([0, 1, 2, 3, 4].map((r) => Boolean(outcomeAt(belowEq, ctx, r)))).toEqual([true, true, true, false, false]);
    const sd = single(cf("A1:A5", '<cfRule type="aboveAverage" dxfId="0" priority="1" stdDev="1"/>'));
    expect([0, 1, 2, 3, 4].map((r) => Boolean(outcomeAt(sd, ctx, r)))).toEqual([false, false, false, false, true]);
  });

  it("重复值 / 唯一值不分大小写，空格不算", () => {
    const ctx = columnCtx(["a", "A", "b", ""]);
    const dup = single(cf("A1:A4", '<cfRule type="duplicateValues" dxfId="0" priority="1"/>'));
    const uniq = single(cf("A1:A4", '<cfRule type="uniqueValues" dxfId="0" priority="1"/>'));
    expect([0, 1, 2, 3].map((r) => Boolean(outcomeAt(dup, ctx, r)))).toEqual([true, true, false, false]);
    expect([0, 1, 2, 3].map((r) => Boolean(outcomeAt(uniq, ctx, r)))).toEqual([false, false, true, false]);
  });

  it("文本类和错误值", () => {
    const ctx = columnCtx(["苹果汁", "#DIV/0!"]);
    const contains = single(cf("A1:A2", '<cfRule type="containsText" dxfId="0" priority="1" text="苹果"/>'));
    const errors = single(cf("A1:A2", '<cfRule type="containsErrors" dxfId="0" priority="1"/>'));
    expect([outcomeAt(contains, ctx, 0), outcomeAt(contains, ctx, 1)]).toEqual([{ dxf: 0 }, null]);
    expect([outcomeAt(errors, ctx, 0), outcomeAt(errors, ctx, 1)]).toEqual([null, { dxf: 0 }]);
  });

  it("整片没有数值时统计给 undefined（调用方跳过）", () => {
    const top = single(cf("A1:A2", '<cfRule type="top10" dxfId="0" priority="1" rank="1"/>'));
    expect(rangeStats(top, columnCtx(["a", "b"]))).toBeUndefined();
  });

  it("cellIs 这类逐格规则不要统计", () => {
    const rule = single(cf("A1", '<cfRule type="cellIs" dxfId="0" priority="1" operator="equal"><formula>1</formula></cfRule>'));
    expect(rangeStats(rule, columnCtx(["1"]))).toBeNull();
  });
});

describe("色阶和数据条", () => {
  it("两色色阶按最小、最大插值，文本格不上色", () => {
    const rule = single(cf("A1:A4", '<cfRule type="colorScale" priority="1"><colorScale><cfvo type="min"/><cfvo type="max"/><color rgb="FF000000"/><color rgb="FFFFFFFF"/></colorScale></cfRule>'));
    const ctx = columnCtx(["0", "10", "5", "x"]);
    expect([0, 1, 2, 3].map((r) => outcomeAt(rule, ctx, r))).toEqual([
      { fill: "#000000" },
      { fill: "#FFFFFF" },
      { fill: "#808080" },
      null,
    ]);
  });

  it("三色色阶中点按百分位", () => {
    const xml = '<cfRule type="colorScale" priority="1"><colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="FFFF0000"/><color rgb="FFFFFF00"/><color rgb="FF00FF00"/></colorScale></cfRule>';
    const rule = single(cf("A1:A3", xml));
    const ctx = columnCtx(["0", "2", "10"]);
    expect([0, 1, 2].map((r) => outcomeAt(rule, ctx, r)?.fill)).toEqual(["#FF0000", "#FFFF00", "#00FF00"]);
  });

  it("数据条长度落在 minLength～maxLength 之间", () => {
    const rule = single(cf("A1:A3", '<cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF5B9BD5"/></dataBar></cfRule>'));
    const ctx = columnCtx(["0", "5", "10"]);
    expect([0, 1, 2].map((r) => outcomeAt(rule, ctx, r))).toEqual([
      { bar: { ratio: 0.1, color: "#5B9BD5" } },
      { bar: { ratio: 0.5, color: "#5B9BD5" } },
      { bar: { ratio: 0.9, color: "#5B9BD5" } },
    ]);
  });

  it("数值固定的 cfvo（num）", () => {
    const rule = single(cf("A1:A2", '<cfRule type="dataBar" priority="1"><dataBar minLength="0" maxLength="100"><cfvo type="num" val="0"/><cfvo type="num" val="20"/></dataBar></cfRule>'));
    const ctx = columnCtx(["5", "40"]);
    expect([0, 1].map((r) => outcomeAt(rule, ctx, r)?.bar.ratio)).toEqual([0.25, 1]);
  });
});
