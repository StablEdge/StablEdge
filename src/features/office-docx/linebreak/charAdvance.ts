import { fontHasBoldFace, fontUnitsPerEm } from "../ui/docxLayout";
import type { LbFontKey } from "./charMeasure";
import { isEastAsianSlot } from "./chars";
import { LB_SCALE_UNIT_EPS, LB_SYNTH_BOLD_SCALE, LB_SYNTH_BOLD_UNITS } from "./constants";

/** 浏览器量出的字形步进 → WPS 步进：合成粗体与字符缩放两条换算（字符网格、字符间距在调用处加）。 */

const FULL_SCALE = 100;

/** 换算要看的字符属性（paragraphChars 的逐字记录满足它）。 */
export interface LbAdvanceChar {
  ch: string;
  font: LbFontKey;
  fontName: string;
  bold: boolean;
  /** 字符缩放（w:w ÷ 100；没写为 1）。 */
  scale: number;
}

/** w:w（百分数）→ 倍数；没写、写 100 或不是正数时为 1。 */
export function scaleOf(value: number | null | undefined): number {
  return value != null && value > 0 && value !== FULL_SCALE ? value / FULL_SCALE : 1;
}

/** 无粗体字面的东亚字体加粗：浏览器合成粗体的步进与 WPS 不同，按常规字宽另加 1 个设计单位计（r10 / y22）。 */
export const synthBold = (c: LbAdvanceChar): boolean =>
  c.bold && isEastAsianSlot(c.ch, null) && fontHasBoldFace(c.fontName) === false;

/** 合成粗体步进倍数：每字加宽 1 个字体设计单位（1 + 1/unitsPerEm）；unitsPerEm 未知时按 1/256（r10）。 */
export const boldScaleOf = (c: LbAdvanceChar): number => {
  const upm = fontUnitsPerEm(c.fontName);
  return upm ? 1 + LB_SYNTH_BOLD_UNITS / upm : LB_SYNTH_BOLD_SCALE;
};

/**
 * 字符缩放（w:w）后的步进。实测：y50（汉字，宋体 / 微软雅黑 × 10.5 / 16pt × 65 / 80 / 150%）、y51（半角数字，
 * Times New Roman / Calibri / 微软雅黑 × 同样的字号和倍数），都用行宽扫描由首行字数反推每字步进，共 232 段。
 * - 字形步进乘倍数，在字体设计单位上向下取整：unitsPerEm 256 的字体 65% 是 166/256、80% 是 204/256
 *   （直接乘的 204.8 和四舍五入的 205 都被排除）。字体度量缺 unitsPerEm 时直接乘。
 * - 字符间距（w:spacing）和字符网格的每字增量不跟着缩放，照原值加在缩放后的步进上（调用处的顺序）。
 * 未查清：取整的确切位置。232 段里本规则 228 段相符；unitsPerEm 2048 的字体差别不到 1 个设计单位，
 * 不符的 4 段都是扫描里的临界一档（数字 10.5pt × 65% 两段、微软雅黑两段，各差 1 个字）。试过的其他取整
 * （不取整 227、按半个 em 的格子向下取整 230、按 OS/2 平均字宽取整 228）也没有一条全部相符。
 * 下一步样例：unitsPerEm 2048 的字体 × 65–99% 逐档 × 更细的行宽扫描。合成粗体、字偶调整与缩放叠加未单独实测。
 */
export function scaledAdvance(advancePx: number, c: LbAdvanceChar): number {
  if (c.scale === 1) return advancePx;
  const upm = fontUnitsPerEm(c.fontName);
  if (!upm) return advancePx * c.scale;
  const unitPx = c.font.sizePx / upm;
  // 字形步进本来就是整数个设计单位：先取整消掉量字误差（浏览器步进精度 1/64px），再乘倍数向下取整。
  const units = Math.round(advancePx / unitPx);
  return Math.floor(units * c.scale + LB_SCALE_UNIT_EPS) * unitPx;
}
