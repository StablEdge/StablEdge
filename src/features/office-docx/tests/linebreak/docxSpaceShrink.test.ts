import { describe, expect, it } from "vitest";

import { breakLines } from "../../linebreak/lineBreaker";
import type { LbBreakFlags } from "../../linebreak/lineSqueeze";
import { buildLineItems, type LbChar } from "../../linebreak/lineItems";
import { planLines } from "../../linebreak/linePlan";

// 等宽假字体：全角 16px、ASCII 8px（含空格），中西文间距 4px，便于手算缺口。
function charsOf(text: string): LbChar[] {
  return Array.from(text, (ch) => {
    const width = /[^\x20-\x7e]/.test(ch) ? 16 : 8;
    return { ch, dom: width, base: width, size: 16, hint: null };
  });
}

const FLAGS: LbBreakFlags = {
  overflow: true,
  kinsoku: true,
  compress: true,
  justified: true,
  compat: 15,
  sizePx: 16,
};

// 12 组「ab 」= 288px，其中 12 个空格共 96px：空格可压上限 0.25 × 96 = 24px。
// 推走末词后本行到第 12 个「ab」为止（280px、11 个空格拉伸），拉回后 12 个空格压缩：
// 缺口 d 须满足 2 × d / 12 ≤ (词宽 + 8 − d) / 11。
const HEAD = "ab ".repeat(12);
const LONG = "abcdefghij"; // 80px：d ≤ 31.06px，空格上限 24px 先到
const SHORT = "abcd"; // 32px：d ≤ 14.12px，先于空格上限

function run(word: string, deficit: number, flags: Partial<LbBreakFlags> = {}, head = HEAD) {
  const all = { ...FLAGS, ...flags };
  const text = `${head}${word} tail`;
  const items = buildLineItems(charsOf(text), {
    autoSpaceDE: true,
    autoSpaceDN: true,
    compress: all.compress,
    kernPunct: true,
  });
  let natural = 0;
  for (let i = 0; i < head.length + word.length; i += 1) natural += items[i]!.width;
  const avail = natural - items[head.length + word.length - 1]!.auto - deficit;
  const starts = breakLines(items, [avail], all);
  const plans = planLines(items, starts, [avail], all, { distribute: false });
  return { text, items, starts, plans, avail, kept: starts[1] === text.indexOf("tail") };
}

function layout(text: string, avail: number, flags: Partial<LbBreakFlags> = {}) {
  const all = { ...FLAGS, ...flags };
  const items = buildLineItems(charsOf(text), {
    autoSpaceDE: true,
    autoSpaceDN: true,
    compress: all.compress,
    kernPunct: true,
  });
  const starts = breakLines(items, [avail], all);
  return { starts, plans: planLines(items, starts, [avail], all, { distribute: false }) };
}

describe("行内空格与标点挤压（y30）", () => {
  const c14 = { compat: 14, justified: false };

  it("放不下的字后面的空格是行尾空格，不计入缺口", () => {
    // 「一，二」48 放得下，「三」差 4px（0.25em）由逗号挤掉；它后面的空格不占行宽。
    expect(layout("一，二三 （四五", 60, c14).starts).toEqual([0, 5]);
  });

  it("compat 14：放不下的开括号紧跟在空格后面时不受每行 0.5em 限制，只看 0.5em × 可挤标点数", () => {
    // 排到「（」为止差 12px（0.75em），「（五」差 28px；可挤「，，，（」共 32px。
    const spaced = layout("一，二，三，四 （五六七八九", 124, c14);
    expect(spaced.starts).toEqual([0, 10]);
    expect(spaced.plans[0]!.width).toBeCloseTo(124, 6);
    // 没有空格时同样的缺口推走（每行 0.5em）。
    expect(layout("一，二，三，四（五六七八九", 116, c14).starts).toEqual([0, 7]);
    // 可挤标点不够（「，，（」共 24px < 28px）：有空格也推走。
    expect(layout("一二，三，四五 （六七八九十", 124, c14).starts).toEqual([0, 8]);
  });

  it("compat 15：放不下的字紧跟在空格后面时，缺口含空格实宽、推走后的余量不含空格", () => {
    // 「五」差 18px（> 1em）；推走后本行到「四」为止余 6px：18·7 ≤ 34·3·6 放得进。
    expect(layout("一，二，三，四 五六七八", 118).starts).toEqual([0, 9]);
    // 余量只有 1px 时比例不够（23·7 > 34·3·1）：推走，下一行从空格后开始。
    expect(layout("一，二，三，四 五六七八", 113).starts).toEqual([0, 8]);
  });
});

describe("行首的开括号不能挤（y31）", () => {
  const c14 = { compat: 14, justified: false };

  it("行内没有别的标点：缺 0.25em 也推走；有一个逗号时只挤逗号", () => {
    expect(layout("（一二三四五", 60, c14).starts).toEqual([0, 3]);
    const comma = layout("（一，二三四", 76, c14);
    expect(comma.starts).toEqual([0, 5]);
    expect(comma.plans[0]!.extras).toEqual([0, 0, -4, 0, 0]);
  });

  it("行中的开括号照旧可挤", () => {
    const mid = layout("一（二三四五", 60, c14);
    expect(mid.starts).toEqual([0, 4]);
    expect(mid.plans[0]!.extras).toEqual([0, -4, 0, 0]);
  });

  it("compat 15 两端对齐：行首开括号不算可挤标点数", () => {
    // 「三」差 9px：只有一个逗号可挤（上限 8px），推走；逗号加行首括号按两个算会留下。
    expect(layout("（一，二三四", 71).starts).toEqual([0, 4]);
    expect(layout("（一，二三四", 73).starts).toEqual([0, 5]);
  });
});

describe("两端对齐行尾西文词压空格拉回本行（y18 / y19）", () => {
  it("缺口 ≤ 1/4 × 本行空格总宽：整词留在本行", () => {
    expect(run(LONG, 23.9).kept).toBe(true);
    expect(run(LONG, 24.1).kept).toBe(false);
  });

  it("短词另受「每个空格的压缩量 ≤ 推走后每个空格拉伸量的一半」限制（末词 of）", () => {
    expect(run(SHORT, 14).kept).toBe(true);
    expect(run(SHORT, 14.3).kept).toBe(false);
  });

  it("左对齐不压（y18 left）；compat 14、没开标点压缩未实测，不压", () => {
    expect(run(LONG, 1, { justified: false }).kept).toBe(false);
    expect(run(LONG, 1, { compat: 14 }).kept).toBe(false);
    expect(run(LONG, 1, { compress: false }).kept).toBe(false);
  });

  it("混排（y20）：可挤标点各 0.5em + 中西文间距压 0.55，放不下的西文词整词拉回", () => {
    // 2 个逗号各可挤 8px + 末词前 1 个间距 4px × 0.55 = 18.2px。
    const head = "中文中文，中文中文，中文";
    expect(run(LONG, 18.1, {}, head).kept).toBe(true);
    expect(run(LONG, 18.3, {}, head).kept).toBe(false);
    // 没有标点：5 个间距（含末词前）共 20px，只能压 11px。
    const glue = "中文ab中文cd中文";
    expect(run(LONG, 10.9, {}, glue).kept).toBe(true);
    expect(run(LONG, 11.1, {}, glue).kept).toBe(false);
  });

  it("混排落版：先压标点到上限，再压中西文间距", () => {
    const head = "中文中文，中文中文，中文";
    const { plans, items, avail } = run(LONG, 18, {}, head);
    const line = plans[0]!;
    expect(line.width).toBeCloseTo(avail, 6);
    const extraOf = (ch: string) =>
      line.extras.filter(
        (_, k) => items[line.start + k]!.ch === ch && items[line.start + k]!.auto > 0,
      );
    expect(line.extras[head.indexOf("，")]).toBeCloseTo(-8, 6);
    // 末词前的间距 4px 压掉 2px：步进比浏览器多 2px（间距本身也由 extras 撑出）。
    expect(extraOf("文")).toHaveLength(1);
    expect(extraOf("文")[0]).toBeCloseTo(2, 6);
  });

  it("落版只压半角空格、各空格均分，行宽恰好等于可用宽", () => {
    const { plans, items, avail } = run(LONG, 20);
    const line = plans[0]!;
    expect(line.width).toBeCloseTo(avail, 6);
    const extras = line.extras.map((extra, k) => ({ extra, ch: items[line.start + k]!.ch }));
    const spaceCuts = extras.filter((e) => e.ch === " " && e.extra !== 0).map((e) => e.extra);
    // 行内 12 个空格各压 20 / 12，行尾空格压成 0 宽（另算）。
    expect(spaceCuts.slice(0, 12).every((cut) => Math.abs(cut + 20 / 12) < 1e-6)).toBe(true);
    expect(extras.filter((e) => e.ch !== " ").every((e) => e.extra === 0)).toBe(true);
  });
});
