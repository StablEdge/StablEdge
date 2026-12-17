import { breakLines } from "../../../linebreak/lineBreaker";
import { buildLineItems, type LbChar, type LbItemFlags } from "../../../linebreak/lineItems";
import { planLines } from "../../../linebreak/linePlan";
import type { LbBreakFlags } from "../../../linebreak/lineSqueeze";

/** 断行各测试共用的造数：等宽假字体、缺省开关、「文字 + 行宽 → 断点与落版」。 */

// 等宽假字体：全角 1em、ASCII 0.5em，字号 16px，便于手算断点。
export const SIZE = 16;
const wide = (ch: string) => /[^\x20-\x7e]/.test(ch);

export function charsOf(text: string): LbChar[] {
  return Array.from(text, (ch) => {
    const width = wide(ch) ? SIZE : SIZE / 2;
    return { ch, dom: width, base: width, size: SIZE, hint: null };
  });
}

export const ITEM_FLAGS: LbItemFlags = {
  autoSpaceDE: true,
  autoSpaceDN: true,
  compress: false,
  kernPunct: true,
};
export const FLAGS: LbBreakFlags = {
  overflow: true,
  kinsoku: true,
  compress: false,
  justified: false,
  compat: 15,
  sizePx: SIZE,
};

export function lines(
  text: string,
  width: number,
  flags: Partial<LbBreakFlags> = {},
  noHang = false,
  itemFlags: Partial<LbItemFlags> = {},
) {
  const all = { ...FLAGS, ...flags };
  const chars = charsOf(text).map((c) => ({ ...c, noHang }));
  const built = buildLineItems(chars, { ...ITEM_FLAGS, compress: all.compress, ...itemFlags });
  const starts = breakLines(built, [width], all);
  return { built, starts, plans: planLines(built, starts, [width], all, { distribute: false }) };
}
