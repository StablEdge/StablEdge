import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DocxBlock, DocxRun, DocxTabStop } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import { setDocxLineMeasurer, type LbMeasureRequest } from "../../linebreak/charMeasure";
import { LB_FALLBACK } from "../../linebreak/constants";
import {
  docxParagraphLines,
  type DocxParagraphLines,
  type LbCharLayout,
} from "../../linebreak/paragraphLines";
import { resolveTab, tabSetupOf, tabStopsPx } from "../../linebreak/tabStops";

/**
 * 制表位（y15_tabs）与文字换行（y16_line_break）接入自算断行：期望值按 WPS PDF 逐字 x 实测的规则换算。
 * 12pt = 16px；假量字器：全角 1em、ASCII 0.5em。twips → px = 1/15。
 */
type Paragraph = Extract<DocxBlock, { kind: "paragraph" }>;

const EM = 16;
const TWIPS_TO_PX = 1 / 15;
const WIDE = 400;
const ASCII_RE = /^[\x20-\x7e]$/;
const fakeMeasurer = (requests: readonly LbMeasureRequest[]) =>
  requests.map((r) => (ASCII_RE.test(r.ch) ? 0.5 : 1) * r.font.sizePx);

function paragraph(text: string, style: Record<string, unknown> = {}): Paragraph {
  const run = {
    id: "r-1",
    text,
    style: {
      bold: false,
      italic: false,
      underline: false,
      fontFamily: "宋体",
      latinFontFamily: "Times New Roman",
      color: "000000",
      sizeHalfPt: 24,
    },
  } as DocxRun;
  return {
    kind: "paragraph",
    id: "p-1",
    text,
    runs: [run],
    style: {
      align: "left",
      marginTopTwips: null,
      marginBottomTwips: null,
      lineTwips: null,
      lineRule: null,
      leftIndentTwips: null,
      rightIndentTwips: null,
      firstLineIndentTwips: null,
      ...style,
    },
  } as Paragraph;
}

const tab = (kind: string, posTwips: number, leader: string | null = null): DocxTabStop => ({
  kind,
  posTwips,
  leader,
});

function lines(block: Paragraph, width = WIDE, defaultTabStopTwips = 420) {
  return docxParagraphLines({
    block,
    view: DOCX_REVIEW_VIEW.MARKUP,
    containerWidthPx: width,
    grid: null,
    defaultFontFamily: "宋体",
    editing: false,
    nested: false,
    settings: { defaultTabStopTwips },
  });
}

function on(result: DocxParagraphLines | null): Extract<DocxParagraphLines, { kind: "on" }> {
  if (result?.kind !== "on") throw new Error(`expected engine on, got ${JSON.stringify(result)}`);
  return result;
}

const charsOf = (result: DocxParagraphLines | null): LbCharLayout[] =>
  on(result).runs.get("r-1")!.text;

/** 第 i 个字的最终步进（dom + extra；制表符 dom = 0）。 */
function advances(text: string, result: DocxParagraphLines | null): number[] {
  return Array.from(text).map((ch, i) => {
    const base = ch === "\t" || ch === "\n" ? 0 : ASCII_RE.test(ch) ? EM / 2 : EM;
    return base + charsOf(result)[i]!.extra;
  });
}

beforeEach(() => setDocxLineMeasurer(fakeMeasurer));
afterEach(() => setDocxLineMeasurer(null));

describe("制表位结算（tabStops）", () => {
  const setup = (tabs: DocxTabStop[], indent = { left: 0, first: 0 }) =>
    tabSetupOf({
      tabs,
      defaultTabStopTwips: 420,
      twipsToPx: TWIPS_TO_PX,
      indent,
      prefix: 0,
      lineWidths: [WIDE, WIDE],
    })!;

  it("缺省停靠点取严格大于当前 x 的整数倍（default：x = 42pt 时去 63pt）", () => {
    expect(resolveTab(setup([]), 0, 16, 0)?.width).toBeCloseTo(12);
    expect(resolveTab(setup([]), 0, 56, 0)?.width).toBeCloseTo(28);
  });

  it("缺省停靠点只在最后一个自定义停靠点之后（left3000 / left1000-past）", () => {
    expect(resolveTab(setup([tab("left", 3000)]), 0, 32, 0)?.width).toBeCloseTo(168);
    // 越过自定义 66.67px 后去下一个缺省 84px。
    expect(resolveTab(setup([tab("left", 1000)]), 0, 80, 0)?.width).toBeCloseTo(4);
  });

  it("右对齐 / 居中停靠点按后文宽度回退，前导符随停靠点（right8306-dot / center4000）", () => {
    expect(resolveTab(setup([tab("right", 6000, "dot")]), 0, 96, 16)).toEqual({
      width: 400 - 16 - 96,
      leader: "dot",
    });
    expect(resolveTab(setup([tab("center", 4000)]), 0, 0, 80)?.width).toBeCloseTo(4000 / 15 - 40);
  });

  it("位置从栏左沿量起，与缩进无关；悬挂缩进首行在左缩进处有隐含停靠点", () => {
    // indent630：左缩进 42px，行内 x = 16 → 栏坐标 58 → 去 84。
    expect(resolveTab(setup([], { left: 42, first: 0 }), 0, 16, 0)?.width).toBeCloseTo(26);
    // hanging840：首行从 0 起，「1.」宽 16 → 去左缩进 56；续行没有隐含停靠点。
    const hanging = setup([], { left: 56, first: -56 });
    expect(resolveTab(hanging, 0, 16, 0)?.width).toBeCloseTo(40);
    expect(resolveTab(hanging, 1, 0, 0)?.width).toBeCloseTo(84 - 56);
  });

  it("小数点 / 竖线制表位没有实测，返回 null", () => {
    expect(tabStopsPx([tab("decimal", 600)], TWIPS_TO_PX)).toBeNull();
    expect(tabStopsPx([tab("bar", 600)], TWIPS_TO_PX)).toBeNull();
    expect(tabStopsPx([tab("end", 600)], TWIPS_TO_PX)).toEqual([
      { kind: "right", pos: 40, leader: null },
    ]);
  });
});

describe("制表符接入断行", () => {
  it("tab 宽 = 到停靠点的距离，写进 extra；前导符写进 leader", () => {
    const text = "一二\t12";
    const result = lines(paragraph(text, { tabs: [tab("right", 6000, "dot")] }));
    expect(advances(text, result)[2]).toBeCloseTo(400 - 32 - 16);
    expect(charsOf(result)[2]!.leader).toBe("dot");
    expect(on(result).lineCount).toBe(1);
  });

  it("两端对齐只撑最后一个 tab 之后的字，tab 位置不动（both-wrap）", () => {
    const text = `一二三\t${"四".repeat(30)}`;
    const result = lines(paragraph(text, { align: "both" }), 410);
    const steps = advances(text, result);
    // 一二三 = 48 → 缺省停靠点 56；tab 前不撑。
    expect(steps.slice(0, 3)).toEqual([EM, EM, EM]);
    expect(steps[3]).toBeCloseTo(8);
    // 首行 56 + 22 字 = 408 ≤ 410：余 2px 撑在 tab 之后的 21 个字间隙上。
    const first = steps.slice(4, 26);
    expect(first.slice(0, 21).every((w) => w > EM)).toBe(true);
    expect(steps.slice(0, 26).reduce((a, b) => a + b, 0)).toBeCloseTo(410);
  });

  it("tab 后的字放不下时在 tab 后断行，tab 留在本行", () => {
    const text = `${"一".repeat(24)}\t二`;
    const result = lines(paragraph(text));
    const chars = charsOf(result);
    expect(chars[24]!.br).toBe(false);
    expect(chars[25]!.br).toBe(true);
    expect(on(result).lineCount).toBe(2);
    // 「一」×24 = 384 → 下一个缺省停靠点 392（≤ 400），tab 宽 8；「二」放不下。
    expect(advances(text, result)[24]).toBeCloseTo(8);
  });

  it("不支持的停靠点 / 越过行尾 → 整段退回 off:tab", () => {
    expect(lines(paragraph("一\t二", { tabs: [tab("bar", 600)] }))).toEqual({
      kind: "off",
      reason: LB_FALLBACK.TAB,
    });
    expect(lines(paragraph("一二\t三"), 40)).toEqual({ kind: "off", reason: LB_FALLBACK.TAB });
  });
});

describe("文字换行（w:br）接入断行", () => {
  const breaksOf = (result: DocxParagraphLines | null) =>
    charsOf(result).flatMap((c, i) => (c.br ? [i] : []));

  it("\\n 后强制换行，后一行不再插引擎换行", () => {
    const result = lines(paragraph("一二\n三四"));
    expect(breaksOf(result)).toEqual([]);
    expect(on(result).plans.map((p) => [p.start, p.end])).toEqual([
      [0, 3],
      [3, 5],
    ]);
    expect(on(result).lineCount).toBe(2);
  });

  it("两端对齐时以 \\n 结束的行不撑满（both-short）", () => {
    const result = lines(paragraph("一二\n三四五六七", { align: "both" }), 4 * EM);
    const extras = charsOf(result).map((c) => c.extra);
    expect(extras.slice(0, 3)).toEqual([0, 0, 0]);
    // 第二行「三四五六」放满（不撑也不挤），第三行「七」是末行。
    expect(on(result).lineCount).toBe(3);
  });

  it("一行放满后的 \\n 留在本行，不另起空行（full-line）", () => {
    const result = lines(paragraph("一二三四\n五"), 4 * EM);
    expect(on(result).plans.map((p) => [p.start, p.end])).toEqual([
      [0, 5],
      [5, 6],
    ]);
  });

  it("段首 / 连续两个 \\n 的空行不计入行数；段末的 \\n 标出 brAfter（trailing）", () => {
    expect(on(lines(paragraph("\n一二"))).lineCount).toBe(1);
    expect(on(lines(paragraph("一\n\n二"))).plans).toHaveLength(3);
    expect(on(lines(paragraph("一\n\n二"))).lineCount).toBe(2);
    const trailing = lines(paragraph("一二\n"));
    expect(charsOf(trailing)[2]!.brAfter).toBe(true);
    expect(on(trailing).lineCount).toBe(1);
  });

  it("\\n 之后的行首空格保留（不像自动折行那样跳过）", () => {
    const result = lines(paragraph("一\n  二"));
    expect(on(result).plans.map((p) => p.start)).toEqual([0, 2]);
  });
});
