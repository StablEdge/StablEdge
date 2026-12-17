import { describe, expect, it } from "vitest";

import { isEastAsianLine, lineHeightValue, registerDocxFontMetrics } from "../../ui/docxLayout";
import type { DocxFontMetrics } from "../../../../generated/commands";

// node 环境无 document：未注册度量的字体回退比例 1.2，便于断言纯数值逻辑。
const RATIO = 1.2;

// 宋体（simsun.ttc）的真实 sfnt 度量：win 比例 1.0，hhea+lineGap 比例 1.1406。
// 东亚行高 = floor(256 × 1.3) / 256 = 332/256 = 1.296875（y41 实测，不是 1.3）。
const SIMSUN_EA = 332 / 256;
const SIMSUN: DocxFontMetrics = {
  unitsPerEm: 256,
  hheaAscent: 220,
  hheaDescent: -36,
  lineGap: 36,
  winAscent: 220,
  winDescent: 36,
  hasCjkName: true,
};

function pt(value: unknown): number {
  expect(typeof value).toBe("string");
  expect(String(value).endsWith("pt")).toBe(true);
  return Number.parseFloat(String(value));
}

describe("lineHeightValue（文档网格语义，未注册字体度量的回退路径）", () => {
  it("exact 规则给绝对行高，网格不参与", () => {
    const v = lineHeightValue(
      400,
      "exact",
      "未安装字体",
      21,
      "字",
      { pitchTwips: 312, type: "lines" },
      null,
    );
    expect(pt(v)).toBeCloseTo(20, 5);
  });

  it("docGrid 无 type（无网格）时按字体自然行高×倍数，不被 linePitch 撑高", () => {
    // 11pt 字，1.5 倍：11 × 1.2 × 1.5 = 19.8pt；linePitch=360(18pt) 不应参与。
    const v = lineHeightValue(360, "auto", "未安装字体", 22, "字", {
      pitchTwips: 360,
      type: null,
    });
    expect(pt(v)).toBeCloseTo(11 * RATIO * 1.5, 5);
  });

  it("type=lines 时缺省单倍行距向上取整到网格", () => {
    // 10.5pt 字自然行高 12.6pt，网格 15.6pt → 占 1 格 = 15.6pt。
    const v = lineHeightValue(null, null, "未安装字体", 21, "字", {
      pitchTwips: 312,
      type: "lines",
    });
    expect(pt(v)).toBeCloseTo(15.6, 5);
  });

  it("type=lines 时多倍行距 = 网格 × max(倍数, 自然行高占的格数)（k_multi15_lines p12：10.5pt 1.5 倍 = 23.4pt）", () => {
    const v = lineHeightValue(360, "auto", "未安装字体", 21, "字", {
      pitchTwips: 312,
      type: "lines",
    });
    expect(pt(v)).toBeCloseTo(15.6 * 1.5, 5);
  });

  it("type=lines 时大字号多倍行距按自然行高的格数（k_multi15_lines p11：16pt 1.5 倍 = 2 格 31.2pt）", () => {
    // 16pt × 1.2 = 19.2pt 占 2 格 > 1.5 倍。
    const v = lineHeightValue(360, "auto", "未安装字体", 32, "字", {
      pitchTwips: 312,
      type: "lines",
    });
    expect(pt(v)).toBeCloseTo(31.2, 5);
  });

  it("段落显式 snapToGrid=false 时单倍行距也不对齐网格", () => {
    const v = lineHeightValue(
      null,
      null,
      "未安装字体",
      21,
      "字",
      { pitchTwips: 312, type: "lines" },
      false,
    );
    expect(pt(v)).toBeCloseTo(10.5 * RATIO, 5);
  });

  it("atLeast 取 max(指定值, 吸附网格后的自然行高)，指定值本身不吸附网格（y27）", () => {
    const grid = { pitchTwips: 312, type: "lines" };
    // 指定 416/20=20.8pt；自然 12.6pt 吸附 15.6pt 网格 = 15.6pt < 20.8pt → 20.8pt（WPS 实测，不是 2 格 31.2pt）。
    expect(pt(lineHeightValue(416, "atLeast", "未安装字体", 21, "字", grid))).toBeCloseTo(20.8, 5);
    // 指定 12pt 小于吸附后的自然行高 → 15.6pt。
    expect(pt(lineHeightValue(240, "atLeast", "未安装字体", 21, "字", grid))).toBeCloseTo(15.6, 5);
  });
});

describe("lineHeightValue（系统字体度量 + Word/WPS GDI 规则）", () => {
  registerDocxFontMetrics({ 宋体: SIMSUN });

  it("东亚行：单倍行距 = 字号 × floor(win × 1.3)/em（宋体 12pt 1.5 倍 = 23.34pt，WPS 实测值）", () => {
    const v = lineHeightValue(360, "auto", "宋体", 24, "中文合同");
    expect(pt(v)).toBeCloseTo(12 * SIMSUN_EA * 1.5, 4);
  });

  it("东亚行的 ×1.3 在设计单位上向下取整（y41：宋体 10.5pt 13.617、22pt 28.53；微软雅黑 22pt 37.736）", () => {
    expect(pt(lineHeightValue(null, null, "宋体", 21, "中文"))).toBeCloseTo(13.6172, 3);
    expect(pt(lineHeightValue(null, null, "宋体", 44, "中文"))).toBeCloseTo(28.5313, 3);
    registerDocxFontMetrics({
      取整测试雅黑: {
        unitsPerEm: 2048,
        hheaAscent: 2167,
        hheaDescent: -536,
        lineGap: 0,
        winAscent: 2167,
        winDescent: 536,
        hasCjkName: true,
      },
    });
    // (2167 + 536) × 1.3 = 3513.9 → 3513。
    const v = lineHeightValue(null, null, "取整测试雅黑", 44, "中文");
    expect(pt(v)).toBeCloseTo((22 * 3513) / 2048, 4);
  });

  it("行网格取整不留容差：自然行高只高出整格 0.06%–1.8% 也占 2 格（y42）", () => {
    const lines = (pitchTwips: number) => ({ pitchTwips, type: "lines" });
    // 宋体 14pt 自然 18.156pt：格距 18.1pt（超 0.31%）、17.85pt（超 1.72%）都占 2 格。
    expect(pt(lineHeightValue(null, null, "宋体", 28, "中文", lines(362)))).toBeCloseTo(36.2, 5);
    expect(pt(lineHeightValue(null, null, "宋体", 28, "中文", lines(357)))).toBeCloseTo(35.7, 5);
    // 宋体 10.5pt 自然 13.617pt：格距 13.6pt（超 0.13%）占 2 格；格距 13.65pt（不到一格）占 1 格。
    expect(pt(lineHeightValue(null, null, "宋体", 21, "中文", lines(272)))).toBeCloseTo(27.2, 5);
    expect(pt(lineHeightValue(null, null, "宋体", 21, "中文", lines(273)))).toBeCloseTo(13.65, 5);
    // 多倍行距同样按自然行高的格数：宋体 14pt 1.5 倍、格距 18.1pt → max(1.5, 2) 格。
    expect(pt(lineHeightValue(360, "auto", "宋体", 28, "中文", lines(362)))).toBeCloseTo(36.2, 5);
  });

  it("西文行落在东亚字体上：仍按 win × 1.3（k_* 矩阵 WPS 实测宋体纯西文段 10.5pt 行高 13.62）", () => {
    // 原期望 hhea 比例 (220+36+36)/256 = 1.14；WPS 按字体（宋体有 CJK 名）而非文字决定 ×1.3。
    const v = lineHeightValue(null, null, "宋体", 24, "Hello World");
    expect(pt(v)).toBeCloseTo(12 * SIMSUN_EA, 4);
  });

  it("西文槽位是东亚字体、东亚槽位是西文字体时，西文行按西文槽位的东亚规则", () => {
    registerDocxFontMetrics({
      西文用东亚字体: { ...SIMSUN, winAscent: 230, winDescent: 40 },
      东亚用西文字体: { ...SIMSUN, hasCjkName: false },
    });
    const v = lineHeightValue(
      null,
      null,
      "东亚用西文字体",
      21,
      "Hello",
      null,
      null,
      "西文用东亚字体",
    );
    expect(pt(v)).toBeCloseTo(10.5 * ((230 + 40) / 256) * 1.3, 4);
  });

  it("没有字的段（空段、只有空格）算西文行；槽位字体是东亚字体时照样 win × 1.3", () => {
    expect(isEastAsianLine("")).toBe(false);
    expect(isEastAsianLine("  ")).toBe(false);
    // 全角空格是东亚字符。
    expect(isEastAsianLine("\u3000")).toBe(true);
    expect(pt(lineHeightValue(null, null, "宋体", 24, ""))).toBeCloseTo(12 * SIMSUN_EA, 4);
    expect(pt(lineHeightValue(null, null, "宋体", 24, " "))).toBeCloseTo(12 * SIMSUN_EA, 4);
  });

  it("中西混排行按东亚规则（取最大行高的一侧）", () => {
    expect(isEastAsianLine("项目 Plan A")).toBe(true);
  });
});

describe("lineHeightValue（度量字体按行文种取槽位）", () => {
  // 西文字体：hhea 比例 1.2207（Calibri 实际度量），无 CJK 名。
  const LATIN: DocxFontMetrics = {
    unitsPerEm: 2048,
    hheaAscent: 1536,
    hheaDescent: -512,
    lineGap: 452,
    winAscent: 1950,
    winDescent: 550,
    hasCjkName: false,
  };
  // 东亚槽位是另一款西文字体（如 docDefaults 的 eastAsia=Times New Roman）。
  const EA_LATIN: DocxFontMetrics = {
    unitsPerEm: 2048,
    hheaAscent: 1825,
    hheaDescent: -443,
    lineGap: 87,
    winAscent: 1825,
    winDescent: 443,
    hasCjkName: false,
  };
  registerDocxFontMetrics({ 宋体: SIMSUN, 西文槽: LATIN, 东亚槽: EA_LATIN });

  it("西文行用西文槽位字体的度量", () => {
    const v = lineHeightValue(null, null, "东亚槽", 22, "Hello", null, null, "西文槽");
    expect(pt(v)).toBeCloseTo(11 * ((1536 + 512 + 452) / 2048), 4);
  });

  it("东亚槽位是宋体、西文槽位是西文字体时，纯西文行不乘 1.3", () => {
    const v = lineHeightValue(null, null, "宋体", 22, "Hello", null, null, "西文槽");
    expect(pt(v)).toBeCloseTo(11 * ((1536 + 512 + 452) / 2048), 4);
  });

  it("东亚行仍用东亚槽位字体的度量", () => {
    const v = lineHeightValue(null, null, "宋体", 24, "中文", null, null, "西文槽");
    expect(pt(v)).toBeCloseTo(12 * SIMSUN_EA, 4);
  });

  it("空段：东亚槽位不是东亚字体时按西文规则、用西文槽位度量", () => {
    const v = lineHeightValue(null, null, "东亚槽", 22, "", null, null, "西文槽");
    expect(pt(v)).toBeCloseTo(11 * ((1536 + 512 + 452) / 2048), 4);
  });

  it("空段、只有空格的段：东亚槽位是宋体也用西文槽位字体的度量（y46）", () => {
    const latin = 11 * ((1536 + 512 + 452) / 2048);
    for (const text of ["", "  "]) {
      const single = lineHeightValue(null, null, "宋体", 22, text, null, null, "西文槽");
      expect(pt(single)).toBeCloseTo(latin, 4);
    }
    // 1.5 倍照常乘在西文槽位的自然行高上。
    const v = lineHeightValue(360, "auto", "宋体", 22, "", null, null, "西文槽");
    expect(pt(v)).toBeCloseTo(latin * 1.5, 4);
  });

  it("未给西文槽位时回落主字体（与分槽前一致）", () => {
    const v = lineHeightValue(null, null, "东亚槽", 22, "Hello");
    expect(pt(v)).toBeCloseTo(11 * ((1825 + 443 + 87) / 2048), 4);
  });
});

describe("lineHeightValue（缺字体的西文行按 westernLineFont，WPS bb3 / bb4）", () => {
  const LATIN: DocxFontMetrics = {
    unitsPerEm: 2048,
    hheaAscent: 1854,
    hheaDescent: -434,
    lineGap: 67,
    winAscent: 1854,
    winDescent: 434,
    hasCjkName: false,
  };
  // 缺字体：度量取东亚回退（宋体），西文字由 Arial 类字体来画。
  registerDocxFontMetrics({
    宋体: SIMSUN,
    西文回退: LATIN,
    缺字体: { ...SIMSUN, westernLineFont: "西文回退" },
  });
  const latin = 12 * ((1854 + 434 + 67) / 2048);

  it("有字的纯西文行按西文回退字体的度量，不乘 1.3", () => {
    expect(
      pt(lineHeightValue(null, null, "缺字体", 24, "Hello", null, null, "缺字体")),
    ).toBeCloseTo(latin, 4);
  });

  it("汉字行与空段仍按东亚回退（宋体）", () => {
    for (const text of ["中文", "", "  "]) {
      expect(pt(lineHeightValue(null, null, "缺字体", 24, text, null, null, "缺字体"))).toBeCloseTo(
        12 * SIMSUN_EA,
        4,
      );
    }
  });

  it("westernLineFont 指向没下发度量的字体时照旧", () => {
    registerDocxFontMetrics({ 缺字体2: { ...SIMSUN, westernLineFont: "没装的字体" } });
    const v = lineHeightValue(null, null, "缺字体2", 24, "Hello", null, null, "缺字体2");
    expect(pt(v)).toBeCloseTo(12 * SIMSUN_EA, 4);
  });
});
