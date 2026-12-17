import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DocxFontMetrics } from "../../../../generated/commands";
import { setDocxLineMeasurer } from "../../linebreak/charMeasure";
import { LB_SYNTH_BOLD_SCALE, LB_SYNTH_BOLD_UNITS } from "../../linebreak/constants";
import { setDocxLineEngineEnabled } from "../../linebreak/paragraphLines";
import { registerDocxFontMetrics } from "../../ui/docxLayout";
import {
  breaks,
  EM,
  fakeMeasurer,
  layoutOf,
  lines,
  paragraph,
  run,
  type RunStyle,
} from "./__fixtures__/docxParagraphLinesFixtures";

beforeEach(() => setDocxLineMeasurer(fakeMeasurer));
afterEach(() => {
  setDocxLineMeasurer(null);
  setDocxLineEngineEnabled(null);
});

describe("docxParagraphLines：字的步进换算", () => {
  it("无粗体字面的东亚字体加粗：步进按常规宽 ×(1+1/256)", () => {
    const metrics: DocxFontMetrics = {
      unitsPerEm: 256,
      hheaAscent: 220,
      hheaDescent: -36,
      lineGap: 36,
      winAscent: 220,
      winDescent: 36,
      hasCjkName: true,
      hasBoldFace: false,
    };
    registerDocxFontMetrics({ 宋体: metrics });
    const layout = layoutOf(lines(paragraph([run("r-1", "一", { bold: true })])), "r-1");
    expect(layout.text[0]!.extra).toBeCloseTo(EM * LB_SYNTH_BOLD_SCALE - (EM + 1), 6);
  });

  it("合成粗体每字加宽 1 个设计单位：upm 1000 的字体按 ×(1+1/1000)（y22）", () => {
    const metrics: DocxFontMetrics = {
      unitsPerEm: 1000,
      hheaAscent: 1160,
      hheaDescent: -288,
      lineGap: 0,
      winAscent: 1160,
      winDescent: 288,
      hasCjkName: false,
      hasBoldFace: false,
    };
    registerDocxFontMetrics({ "Noto Serif SC": metrics });
    const block = paragraph([run("r-1", "一", { bold: true, fontFamily: "Noto Serif SC" })]);
    const layout = layoutOf(lines(block), "r-1");
    expect(layout.text[0]!.extra).toBeCloseTo(EM * (1 + LB_SYNTH_BOLD_UNITS / 1000) - (EM + 1), 6);
  });

  it("负字距把步进压到 0 为止，不按负宽多排字（w_eced6765 p6）", () => {
    // 空格 8px、字距 −200 twips × 2 = −26.67px：按 0 计时「一二 三四」正好 64，「五」换行。
    const block = paragraph([
      run("r-1", "一二"),
      run("r-2", " ", { characterSpacingTwips: -200 }),
      run("r-3", "三四五"),
    ]);
    const result = lines(block);
    expect(breaks(layoutOf(result, "r-3").text)).toEqual([2]);
    expect(layoutOf(result, "r-2").text[0]!.extra).toBe(-EM / 2);
  });

  it("字符缩放（w:w）：步进乘倍数参与断行，落版带 scale / advance，extra 是缩放前的量（y50）", () => {
    const text = "一二三四五六七八";
    const plain = lines(paragraph([run("r-1", text)]));
    expect(plain?.kind === "on" && plain.lineCount).toBe(2);
    const scaled = lines(paragraph([run("r-1", text, { characterScale: 50 })]));
    expect(scaled?.kind === "on" && scaled.lineCount).toBe(1);
    const first = layoutOf(scaled, "r-1").text[0]!;
    expect(first.scale).toBe(0.5);
    expect(first.advance).toBeCloseTo(EM / 2, 6);
    expect(first.extra).toBeCloseTo(0, 6);
    expect(layoutOf(plain, "r-1").text[0]!.scale).toBeUndefined();
  });

  it("字符缩放在字体设计单位上向下取整，字符间距不跟着缩放（y50）", () => {
    const metrics: DocxFontMetrics = {
      unitsPerEm: 256,
      hheaAscent: 220,
      hheaDescent: -36,
      lineGap: 36,
      winAscent: 220,
      winDescent: 36,
      hasCjkName: true,
      hasBoldFace: false,
    };
    registerDocxFontMetrics({ 宋体: metrics });
    const advance = (style: RunStyle) =>
      layoutOf(lines(paragraph([run("r-1", "一", style)])), "r-1").text[0]!.advance;
    // 256 × 0.65 = 166.4 → 166；256 × 0.8 = 204.8 → 204（不是四舍五入的 205）。
    expect(advance({ characterScale: 65 })).toBeCloseTo((166 / 256) * EM, 6);
    expect(advance({ characterScale: 80 })).toBeCloseTo((204 / 256) * EM, 6);
    expect(advance({ characterScale: 150 })).toBeCloseTo(1.5 * EM, 6);
    // 字距 20 twips × 2 = 2pt = 2.667px，原样加在缩放后的步进上。
    expect(advance({ characterScale: 150, characterSpacingTwips: 20 })).toBeCloseTo(
      1.5 * EM + (2 * 96) / 72,
      6,
    );
  });
});
