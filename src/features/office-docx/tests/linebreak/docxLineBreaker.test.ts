import { describe, expect, it } from "vitest";

import { canBreakBefore, isEastAsianSlot } from "../../linebreak/chars";
import { buildLineItems } from "../../linebreak/lineItems";
import { planLines } from "../../linebreak/linePlan";
import { charsOf, FLAGS, ITEM_FLAGS, lines } from "./__fixtures__/docxLineBreakerFixtures";

describe("断行字符规则", () => {
  it("禁则：句读不到行首；kinsoku=0 只保留弱禁则", () => {
    expect(canBreakBefore(["一", "，"], 1, true)).toBe(false);
    expect(canBreakBefore(["一", "！"], 1, true)).toBe(false);
    expect(canBreakBefore(["一", "！"], 1, false)).toBe(true);
    expect(canBreakBefore(["一", "，"], 1, false)).toBe(false);
    expect(canBreakBefore(["（", "一"], 1, true)).toBe(false);
  });

  it("西文词不拆、空格后可断、连字符后可断", () => {
    expect(canBreakBefore(["a", "b"], 1, true)).toBe(false);
    expect(canBreakBefore([" ", "b"], 1, true)).toBe(true);
    expect(canBreakBefore(["a", " "], 1, true)).toBe(false);
    expect(canBreakBefore(["-", "b"], 1, true)).toBe(true);
    // r12：/ 与 . 后不断（URL 整个推到下一行）。
    expect(canBreakBefore(["/", "b"], 1, true)).toBe(false);
    expect(canBreakBefore([".", "b"], 1, true)).toBe(false);
    expect(canBreakBefore(["a", "中"], 1, true)).toBe(true);
  });

  it("带重音拉丁、西里尔、希腊字母同样不拆词，其余非全角字符两侧照旧可断（y25）", () => {
    expect(canBreakBefore(["í", "f"], 1, true)).toBe(false);
    expect(canBreakBefore(["a", "ñ"], 1, true)).toBe(false);
    expect(canBreakBefore(["ж", "е"], 1, true)).toBe(false);
    expect(canBreakBefore(["ψ", "υ"], 1, true)).toBe(false);
    expect(canBreakBefore(["×", "×"], 1, true)).toBe(true);
    expect(canBreakBefore(["す", "る"], 1, true)).toBe(true);
    expect(canBreakBefore(["é", "中"], 1, true)).toBe(true);
    // 「¿ ¡」后不断；词中的撇号后不断，中文里的右引号后照旧可断。
    expect(canBreakBefore(["¿", "P"], 1, true)).toBe(false);
    expect(canBreakBefore(["l", "’", "é"], 2, true)).toBe(false);
    expect(canBreakBefore(["甲", "’", "a"], 2, true)).toBe(true);
  });

  it("弯引号默认西文槽位，hint=eastAsia 归东亚", () => {
    expect(isEastAsianSlot("“", null)).toBe(false);
    expect(isEastAsianSlot("“", "eastAsia")).toBe(true);
    expect(isEastAsianSlot("，", null)).toBe(true);
  });
});

describe("断行单元", () => {
  it("中西文间距记在左字上：字母看 DE、数字看 DN", () => {
    const space = buildLineItems(charsOf("中A"), ITEM_FLAGS)[0];
    expect(space).toMatchObject({ width: 20, auto: 4 });
    expect(buildLineItems(charsOf("A中"), ITEM_FLAGS)[0]).toMatchObject({ width: 12, auto: 4 });
    const noDn = buildLineItems(charsOf("中1"), { ...ITEM_FLAGS, autoSpaceDN: false });
    expect(noDn[0]!.width).toBe(16);
    const noDe = buildLineItems(charsOf("中1A中"), { ...ITEM_FLAGS, autoSpaceDE: false });
    expect(noDe[0]!.width).toBe(20);
    expect(noDe[2]!.width).toBe(8);
  });

  it("相邻全角标点：闭+闭挤前一个，开+开挤后一个", () => {
    const close = buildLineItems(charsOf("。」"), ITEM_FLAGS);
    expect(close.map((i) => i.width)).toEqual([8, 16]);
    const open = buildLineItems(charsOf("（「"), ITEM_FLAGS);
    expect(open.map((i) => i.width)).toEqual([16, 8]);
  });

  it("两字所在 run 有一个没开字距调整就不挤（r16 / r17）", () => {
    const noKern = (text: string, at: number) =>
      charsOf(text).map((c, i) => (i === at ? { ...c, noKern: true } : c));
    const widths = (text: string, at: number) =>
      buildLineItems(noKern(text, at), ITEM_FLAGS).map((i) => i.width);
    expect(widths("。」", 0)).toEqual([16, 16]);
    expect(widths("。」", 1)).toEqual([16, 16]);
    expect(widths("（「", 0)).toEqual([16, 16]);
    expect(widths("（「", 1)).toEqual([16, 16]);
    expect(widths("。」一", 2)).toEqual([8, 16, 16]);
  });

  it("noPunctuationKerning：相邻标点不挤（r13）", () => {
    const flags = { ...ITEM_FLAGS, kernPunct: false };
    expect(buildLineItems(charsOf("。」"), flags).map((i) => i.width)).toEqual([16, 16]);
    expect(buildLineItems(charsOf("（「"), flags).map((i) => i.width)).toEqual([16, 16]);
  });

  it("挤压量：开 compress 后闭类 / 开类标点各 0.5em，已被挤过的不再挤，问号不挤", () => {
    const items = buildLineItems(charsOf("。」一？（"), { ...ITEM_FLAGS, compress: true });
    expect(items.map((i) => i.cap)).toEqual([0, 8, 0, 0, 8]);
  });
});

describe("breakLines / planLines", () => {
  it("等宽贪心断行", () => {
    expect(lines("一二三四五六七八九十", 64).starts).toEqual([0, 4, 8]);
  });

  it("行尾半角标点整个超出版心：只看 asciiOverflow，只限一个，compat ≥ 15 只在两端对齐（y26 / y27）", () => {
    const on = { compat: 14, overflow: false, asciiOverflow: true };
    // 汉字行：3 字满行后的「.」留在本行并悬挂；不开时连前一个字推走。
    const cjk = lines("一二三.四五", 48, on);
    expect(cjk.starts).toEqual([0, 4]);
    expect(cjk.plans[0]!.hang).toBe(3);
    // 推走后第二行「三.四」占 40，「五」放不下再起一行。
    expect(lines("一二三.四五", 48, { compat: 14, overflow: true }).starts).toEqual([0, 2, 5]);
    // 西文行：标点后面是空格，下一行从空格后开始。
    const latin = lines("ab cd. ef", 40, on);
    expect(latin.starts).toEqual([0, 7]);
    expect(latin.plans[0]!.hang).toBe(5);
    // 两个标点连排：第一个放不下就整词推走。推走后第二行「cd.) 」占满 40，「ef」再起一行。
    expect(lines("ab cd.) ef", 40, on).starts).toEqual([0, 3, 8]);
    // % 不在表里：同样整词推走，第二行「cd% 」占 32，「ef」16 放不下。
    expect(lines("ab cd% ef", 40, on).starts).toEqual([0, 3, 7]);
    expect(lines("ab cd. ef", 40, { ...on, compat: 15 }).starts).toEqual([0, 3, 7]);
    expect(lines("ab cd. ef", 40, { ...on, compat: 15, justified: true }).starts).toEqual([0, 7]);
  });

  it("长词放不下：缺省逐字断开；keepWords（自动调整列宽的表格，y5）整词留在一行", () => {
    // 行宽 2 个全角 = 4 个半角；"ABCDEFGH" 8 个半角、中间没有断行机会。
    expect(lines("一ABCDEFGH二", 32).starts).toEqual([0, 1, 5, 9]);
    expect(lines("一ABCDEFGH二", 32, { keepWords: true }).starts).toEqual([0, 1, 9]);
    expect(lines("ABCDEFGH", 32, { keepWords: true }).starts).toEqual([0]);
  });

  it("行尾全角空格留在本行、不另起一行（y14）", () => {
    expect(lines("一二三四\u3000", 64).starts).toEqual([0]);
    expect(lines("一二三四\u3000\u3000", 64).starts).toEqual([0]);
    expect(lines("一二三四\u3000五六", 64).starts).toEqual([0, 5]);
    expect(lines("一二三\u3000\u3000五六", 64).starts).toEqual([0, 5]);
  });

  it("禁则回退到上一个可断点（左对齐 compat 15：不悬挂）", () => {
    expect(lines("一二三，四五", 48).starts).toEqual([0, 2, 5]);
  });

  it("两端对齐 + overflowPunct：行尾逗号悬挂", () => {
    const { starts, plans } = lines("一二三，四五", 48, { justified: true });
    expect(starts).toEqual([0, 4]);
    expect(plans[0]).toMatchObject({ hang: 3, width: 48 });
    expect(plans[0]!.extras).toEqual([0, 0, 0, 0]);
  });

  it("compat 14 左对齐也悬挂", () => {
    expect(lines("一二三，四五", 48, { compat: 14 }).starts).toEqual([0, 4]);
  });

  it("非东亚语言（en-US）不悬挂：不压缩时推走、压缩时行尾压缩照常（r11）", () => {
    const plain = lines("一二三，四五", 48, { justified: true }, true);
    expect(plain.starts).toEqual([0, 2, 5]);
    expect(plain.plans.every((p) => p.hang === null)).toBe(true);
    const squeeze = lines("一二三，四五", 56, { justified: true, compress: true }, true);
    expect(squeeze.starts).toEqual([0, 4]);
    expect(squeeze.plans[0]!.hang).toBeNull();
    expect(squeeze.plans[0]!.extras).toEqual([0, 0, 0, -8]);
  });

  it("不压缩时推走，非末行两端撑满", () => {
    const { starts, plans } = lines("一二三，四五", 56, { justified: true, overflow: false });
    expect(starts).toEqual([0, 2, 5]);
    expect(plans[0]!.extras).toEqual([24, 0]);
    expect(plans[2]!.extras).toEqual([0]);
  });

  it("行尾空格压成 0 宽、下一行不以空格开头", () => {
    const { starts, plans } = lines("ab  cd", 24);
    expect(starts).toEqual([0, 4]);
    expect(plans[0]!.extras).toEqual([0, 0, -8, -8]);
  });

  it("行尾字去掉记在它上面的中西文间距", () => {
    const { starts, plans } = lines("一二中A", 48);
    expect(starts).toEqual([0, 3]);
    expect(plans[0]!.extras).toEqual([0, 0, 0]);
  });

  it("分散对齐末行也撑满", () => {
    const all = { ...FLAGS, justified: true };
    const items = buildLineItems(charsOf("一二"), ITEM_FLAGS);
    const plans = planLines(items, [0], [64], all, { distribute: true });
    expect(plans[0]!.extras).toEqual([32, 0]);
  });
});
