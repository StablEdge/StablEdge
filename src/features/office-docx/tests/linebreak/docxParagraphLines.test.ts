import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DocxRun } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import { setDocxLineMeasurer } from "../../linebreak/charMeasure";
import { LB_FALLBACK } from "../../linebreak/constants";
import { setDocxLineEngineEnabled } from "../../linebreak/paragraphLines";
import {
  breaks,
  EM,
  fakeMeasurer,
  layoutOf,
  lines,
  paragraph,
  run,
  SIZE_HALF_PT,
  type RunStyle,
} from "./__fixtures__/docxParagraphLinesFixtures";

beforeEach(() => setDocxLineMeasurer(fakeMeasurer));
afterEach(() => {
  setDocxLineMeasurer(null);
  setDocxLineEngineEnabled(null);
});

describe("docxParagraphLines", () => {
  it("逐行断点映射回 run 的码位", () => {
    const result = lines(paragraph([run("r-1", "一二三"), run("r-2", "四五六七八九十")]));
    expect(result?.kind === "on" && result.lineCount).toBe(3);
    expect(breaks(layoutOf(result, "r-1").text)).toEqual([]);
    expect(breaks(layoutOf(result, "r-2").text)).toEqual([1, 5]);
  });

  it("带标记视图里被删文字参与断行，最终版不参与", () => {
    const block = paragraph([run("r-1", "一二三", {}, { deletedText: "四五" })]);
    const markup = layoutOf(lines(block), "r-1");
    expect(markup.deleted).toHaveLength(2);
    expect(breaks(markup.deleted)).toEqual([1]);
    const final = lines(block, { view: DOCX_REVIEW_VIEW.FINAL });
    expect(final?.kind === "on" && final.lineCount).toBe(1);
  });

  it("编号前缀占首行宽度（编号字宽 + 0.5em）", () => {
    const block = paragraph([run("r-1", "一二三四五")], { numberingText: "1." });
    expect(breaks(layoutOf(lines(block), "r-1").text)).toEqual([2]);
  });

  it("行宽扣掉左缩进与首行缩进（与 CSS 缩进同一来源）", () => {
    const block = paragraph([run("r-1", "一二三四五六")]);
    block.style.leftIndentTwips = 240;
    block.style.firstLineIndentTwips = 240;
    expect(breaks(layoutOf(lines(block), "r-1").text)).toEqual([2, 5]);
  });

  it("两端对齐行尾逗号悬挂：hang = 该字最终宽度", () => {
    const block = paragraph([run("r-1", "一二三四，五")]);
    block.style.align = "both";
    const layout = layoutOf(lines(block), "r-1");
    expect(breaks(layout.text)).toEqual([5]);
    expect(layout.text[4]!.hang).toBe(EM);
  });

  it("run 的东亚语言是 en-US 时不悬挂；zh-CN / 没写时照旧悬挂（r11）", () => {
    const block = (lang?: string) => {
      const p = paragraph([run("r-1", "一二三四，五", lang ? { langEastAsia: lang } : {})]);
      p.style.align = "both";
      return p;
    };
    expect(breaks(layoutOf(lines(block("en-US")), "r-1").text)).toEqual([3]);
    expect(breaks(layoutOf(lines(block("zh-CN")), "r-1").text)).toEqual([5]);
    expect(breaks(layoutOf(lines(block()), "r-1").text)).toEqual([5]);
  });

  it("相邻标点挤压只在 run 的 w:kern 生效时做（字号 ≥ val；r16）", () => {
    const first = (style: RunStyle) =>
      layoutOf(lines(paragraph([run("r-1", "。」", style)])), "r-1").text[0]!.extra;
    expect(first({ kernHalfPt: 2 })).toBe(-EM / 2);
    expect(first({ kernHalfPt: SIZE_HALF_PT })).toBe(-EM / 2);
    expect(first({})).toBe(0);
    expect(first({ kernHalfPt: 0 })).toBe(0);
    expect(first({ kernHalfPt: SIZE_HALF_PT + 4 })).toBe(0);
  });

  it("w:kern 生效时字偶间距计入前一个字的步进：只在同一 run 里做（y28）", () => {
    setDocxLineMeasurer(fakeMeasurer, (requests) =>
      requests.map((r) => (r.pair === "AV" ? -2 : 0)),
    );
    const first = (runs: DocxRun[]) => layoutOf(lines(paragraph(runs)), "r-1").text[0]!.extra;
    expect(first([run("r-1", "AVA", { kernHalfPt: 2 })])).toBe(-2);
    expect(first([run("r-1", "AVA")])).toBe(0);
    expect(first([run("r-1", "AVA", { kernHalfPt: SIZE_HALF_PT + 4 })])).toBe(0);
    expect(first([run("r-1", "A", { kernHalfPt: 2 }), run("r-2", "VA", { kernHalfPt: 2 })])).toBe(
      0,
    );
  });

  it("compat 15 左对齐不悬挂：逗号连同前一字推到下一行", () => {
    const settings = { compatMode: 15 };
    const layout = layoutOf(lines(paragraph([run("r-1", "一二三四，五")]), { settings }), "r-1");
    expect(breaks(layout.text)).toEqual([3]);
  });

  it("compat 写了 useAltKinsokuLineBreakRules 时不悬挂：逗号连同前一字推到下一行（y21）", () => {
    const block = paragraph([run("r-1", "一二三四，五")]);
    const breaksOf = (settings: object) => breaks(layoutOf(lines(block, { settings }), "r-1").text);
    expect(breaksOf({ compatMode: 14, useAltKinsokuLineBreakRules: true })).toEqual([3]);
    expect(breaksOf({ compatMode: 14, useAltKinsokuLineBreakRules: false })).toEqual([5]);
    expect(breaksOf({ compatMode: 14 })).toEqual([5]);
  });

  it("两份文档设置不同：同一段落交替排版互不影响（设置随文档下传，不走全局）", () => {
    const block = paragraph([run("r-1", "一二三四，五")]);
    const docA = { compatMode: 15 };
    const docB = { compatMode: 14 };
    const breaksOf = (settings: object) => breaks(layoutOf(lines(block, { settings }), "r-1").text);
    expect(breaksOf(docA)).toEqual([3]);
    expect(breaksOf(docB)).toEqual([5]);
    // 再排一次 A：B 的设置不会覆盖 A（旧实现是模块级全局，后注册者覆盖）。
    expect(breaksOf(docA)).toEqual([3]);
    expect(breaksOf({ compatMode: 14, noPunctuationKerning: true })).toEqual([5]);
  });

  it("空段不接入（照旧渲染）", () => {
    expect(lines(paragraph([run("r-1", " ")]))).toBeNull();
  });

  const one = () => paragraph([run("r-1", "一")]);
  const image = { images: [{ relationshipId: "rId1", widthEmu: 1, heightEmu: 1 }] };
  it.each([
    ["嵌套段落", one(), { nested: true }, LB_FALLBACK.NESTED],
    ["正在编辑", one(), { editing: true }, LB_FALLBACK.EDITING],
    ["没有内容区宽度", one(), { containerWidthPx: null }, LB_FALLBACK.NO_WIDTH],
    [
      "小数点对齐制表位（未实测）",
      paragraph([run("r-1", "一\t二")], {
        style: { ...paragraph([]).style, tabs: [{ kind: "decimal", posTwips: 600, leader: null }] },
      }),
      {},
      LB_FALLBACK.TAB,
    ],
    ["停靠点越过行尾（未实测）", paragraph([run("r-1", "一二三\t四")]), {}, LB_FALLBACK.TAB],
    ["复杂文种", paragraph([run("r-1", "一\u0627")]), {}, LB_FALLBACK.COMPLEX_SCRIPT],
    ["组合字符", paragraph([run("r-1", "e\u0301")]), {}, LB_FALLBACK.CLUSTER],
    ["内嵌图片", paragraph([run("r-1", "一", {}, image)]), {}, LB_FALLBACK.IMAGE],
  ])("%s → 退回", (_name, block, overrides, reason) => {
    expect(lines(block, overrides)).toEqual({ kind: "off", reason });
  });

  it("集中开关关闭 → 整体退回", () => {
    setDocxLineEngineEnabled(false);
    expect(lines(one())).toEqual({ kind: "off", reason: LB_FALLBACK.DISABLED });
    setDocxLineEngineEnabled(null);
    expect(lines(one())?.kind).toBe("on");
  });

  it("量不出字宽（无 DOM）时退回", () => {
    setDocxLineMeasurer(null);
    expect(lines(one())).toEqual({ kind: "off", reason: LB_FALLBACK.UNMEASURABLE });
  });
});
