import fs from "node:fs";
import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";

import { systemFontMapFrom } from "./docx-font-fallback.mjs";
import { documentFonts } from "./docx-font-usage.mjs";
import { measuredLayoutMetrics } from "./docx-layout-metrics-data.mjs";

/** 前端东亚行高公式：行高 = 字号 × (winAscent+winDescent)/em × 1.3。 */
const linePt = (metric, sizePt) => ((metric.winAscent + metric.winDescent) / metric.unitsPerEm) * 1.3 * sizePt;

// WPS 12.1.0.29690 实测行距（pt）：[字体, 12pt, 16pt]，四类行相同。
const MEASURED_PITCH = [
  ["方正仿宋_GBK", 17.39, 23.19],
  ["方正小标宋简体", 18.28, 24.37],
  ["方正楷体_GBK", 17.06, 22.75],
  ["华文中宋", 17.75, 23.67],
  ["华文细黑", 16.84, 22.45],
  ["思源黑体", 22.59, 30.11],
];

describe("缺字体行高实测表", () => {
  it("表内度量代入前端公式还原实测行距（≥2 种字体 × 2 个字号，误差 ≤0.05pt）", () => {
    const table = measuredLayoutMetrics(true);
    for (const [name, at12, at16] of MEASURED_PITCH) {
      const metric = table.get(name.toLowerCase());
      expect(Math.abs(linePt(metric, 12) - at12), `${name} 12pt`).toBeLessThanOrEqual(0.05);
      expect(Math.abs(linePt(metric, 16) - at16), `${name} 16pt`).toBeLessThanOrEqual(0.05);
    }
  });

  it("带行高的每条都与系统字体度量同形：西文行和空段也按东亚行高算，基线落在行内", () => {
    const table = measuredLayoutMetrics(true);
    const withMetrics = [...table].filter(([, metric]) => metric);
    expect(withMetrics.length).toBeGreaterThanOrEqual(2);
    for (const [name, metric] of withMetrics) {
      expect(name).toBe(name.toLowerCase());
      expect(metric.hasCjkName, name).toBe(true);
      expect(metric.unitsPerEm).toBeGreaterThan(0);
      expect(metric.winAscent, name).toBeGreaterThan(0);
      expect(metric.winDescent, name).toBeGreaterThan(0);
      expect(metric.hheaAscent - metric.hheaDescent + metric.lineGap).toBe(metric.winAscent + metric.winDescent);
      const ratio = linePt(metric, 1);
      expect(ratio, name).toBeGreaterThan(1.3);
      expect(ratio, name).toBeLessThan(2);
    }
  });

  it("近似条目取中文行和空段的实测值（方正仿宋简体 12pt 17.52 / 16pt 23.38）", () => {
    const metric = measuredLayoutMetrics(true).get("方正仿宋简体");
    expect(Math.abs(linePt(metric, 12) - 17.52)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(linePt(metric, 16) - 23.38)).toBeLessThanOrEqual(0.05);
  });

  it("实测按回退字体排的记为 null；没量过的名字不在表里", () => {
    const table = measuredLayoutMetrics(true);
    for (const name of ["仿宋_gb2312", "方正姚体", "stheiti"]) {
      expect(table.has(name), name).toBe(true);
      expect(table.get(name), name).toBeNull();
    }
    expect(table.has("不存在的字体乙")).toBe(false);
    expect(table.has("宋体")).toBe(false);
  });

  it("开关关闭时为空表", () => {
    expect(measuredLayoutMetrics(false).size).toBe(0);
    expect(measuredLayoutMetrics(true).size).toBe(measuredLayoutMetrics().size);
  });
});

describe("缺字体度量查找顺序：已安装 → 实测表 → WPS 度量表 → 回退字体", () => {
  const SONG = { unitsPerEm: 256, winAscent: 220, winDescent: 36, hheaAscent: 220, hheaDescent: -36, lineGap: 0, hasCjkName: true };
  const OWN = { ...SONG, winAscent: 300 };
  const WPS = { ...SONG, winAscent: 400 };
  const face = (name) =>
    ["simsun", "宋体"].includes(String(name ?? "").toLowerCase())
      ? { family: "SimSun", families: ["SimSun", "宋体"], cjk: true, metrics: SONG }
      : null;
  const metricsFor = (names) => Object.fromEntries(names.filter((name) => face(name)).map((name) => [name, SONG]));
  const system = systemFontMapFrom({ mapper: [["DEFAULT", String(0x86)], ["SimSun", String(0x86)]] });
  const blocksOf = (...fonts) => fonts.map((fontFamily) => ({ kind: "paragraph", runs: [{ style: { fontFamily } }] }));
  const run = (fonts, options) =>
    documentFonts(blocksOf(...fonts), { defaultRun: {} }, new JSZip(), "", { system, face, metricsFor, ...options });

  afterEach(() => vi.restoreAllMocks());

  it("两张表的四种开关组合", async () => {
    const own = new Map([["缺字体甲", OWN]]);
    const wps = new Map([["缺字体甲", WPS]]);
    const none = new Map();
    const pick = async (measuredMetrics, layoutMetrics) =>
      (await run(["缺字体甲"], { measuredMetrics, layoutMetrics })).fontMetrics["缺字体甲"];
    expect(await pick(own, wps)).toBe(OWN);
    expect(await pick(own, none)).toBe(OWN);
    expect(await pick(none, wps)).toBe(WPS);
    expect(await pick(none, none)).toBe(SONG);
  });

  it("实测按回退字体排的（表里记为 null）直接用回退字体的度量，不查 WPS 度量表", async () => {
    const wps = new Map([
      ["缺字体甲", WPS],
      ["缺字体丙", WPS],
    ]);
    const out = await run(["缺字体甲", "缺字体丙"], { measuredMetrics: new Map([["缺字体甲", null]]), layoutMetrics: wps });
    expect(out.fontMetrics["缺字体甲"]).toBe(SONG);
    expect(out.fontMetrics["缺字体丙"]).toBe(WPS);
    expect(out.fontFallbacks["缺字体甲"]).toEqual(["SimSun"]);
  });

  it("按小写名查表，输出仍用文档里的写法；已安装字体即使在表里也用它自己的度量", async () => {
    const out = await run(["Missing_GBK", "宋体"], {
      measuredMetrics: new Map([["missing_gbk", OWN], ["宋体", OWN]]),
      layoutMetrics: new Map(),
    });
    expect(out.fontMetrics.Missing_GBK).toBe(OWN);
    expect(out.fontMetrics["宋体"]).toBe(SONG);
    expect(out.fontFallbacks.Missing_GBK).toEqual(["SimSun"]);
  });

  it("缺的字体都在实测表里时不读 WPS 安装目录；有表外字体时才读", async () => {
    const read = vi.spyOn(fs, "readFileSync");
    const rooted = (layoutAppRoot) => ({ system: { ...system, layoutAppRoot } });
    const inTable = await run(["方正仿宋_GBK"], rooted("Z:\\不存在的目录\\WPS-甲"));
    expect(inTable.fontMetrics["方正仿宋_GBK"]).toBe(measuredLayoutMetrics(true).get("方正仿宋_gbk"));
    expect(read).not.toHaveBeenCalled();
    const outside = await run(["方正仿宋_GBK", "表外缺字体"], rooted("Z:\\不存在的目录\\WPS-乙"));
    expect(read).toHaveBeenCalledTimes(1);
    expect(outside.fontMetrics["表外缺字体"]).toBe(SONG);
  });
});
