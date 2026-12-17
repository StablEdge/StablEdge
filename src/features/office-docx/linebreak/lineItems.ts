import {
  LB_ADJACENT_SQUEEZE_EM,
  LB_AUTOSPACE_EM,
  LB_PUNCT_CAP_EM,
  LB_SQUEEZABLE_MIN_EM,
} from "./constants";
import {
  isAsciiAlnum,
  isAsciiDigit,
  isClosePunct,
  isEastAsianSlot,
  isIdeograph,
  isOpenPunct,
  isSqueezablePunct,
} from "./chars";

/** 量好的一个字：dom = 浏览器里的实际步进；base = WPS 步进（已含合成粗体、字符网格、字符间距）。单位 px。 */
export interface LbChar {
  ch: string;
  dom: number;
  base: number;
  size: number;
  hint: string | null;
  /** run 的东亚语言不是东亚语言（如 en-US）：本字不能悬挂。缺省 = 可以。 */
  noHang?: boolean;
  /** run 没开字距调整（w:kern 没写、为 0 或大于字号）：本字与前后字都不做相邻标点挤压（r16 / r17）。缺省 = 做。 */
  noKern?: boolean;
  /** 字符缩放倍数（w:w ÷ 100）；不缩放时不带。base 已按它算，dom 仍是不缩放的浏览器步进。 */
  scale?: number;
  /** 不能在本字之前断行（注音 run 第二个字起，整个注音不拆，见 rubyChars）。缺省 = 照常。 */
  glue?: boolean;
}

/**
 * 断行单元。width = 排进行里的宽度（含记在本字上的中西文间距、相邻标点挤压）；
 * auto = 记在本字上的中西文间距（本字在行尾时不占宽，不参与挤压）；cap = 标点最多可挤量。
 * size = 横向的 em：字号 × 字符缩放。中西文间距、相邻标点挤压、可挤量都按它算（y50_scale_mixed：缩放的正文段里
 * 这些量跟着字宽一起缩放，按不缩放的字号算时 65 / 80% 每行少排 1–2 字、150% 多排 1 字）。
 */
export interface LbItem {
  ch: string;
  dom: number;
  width: number;
  size: number;
  auto: number;
  cap: number;
  noHang: boolean;
  /** 同 LbChar.glue。 */
  glue?: boolean;
}

export interface LbItemFlags {
  /** autoSpaceDE：中文与西文字母之间自动加间距。 */
  autoSpaceDE: boolean;
  /** autoSpaceDN：中文与数字之间自动加间距。 */
  autoSpaceDN: boolean;
  /** characterSpacingControl = compressPunctuation*：标点可挤。 */
  compress: boolean;
  /** 相邻全角标点挤半个字；settings.xml 写了 noPunctuationKerning 时关（r13）。 */
  kernPunct: boolean;
}

function autoSpaceApplies(a: string, b: string, flags: LbItemFlags): boolean {
  const pair = (isIdeograph(a) && isAsciiAlnum(b)) || (isAsciiAlnum(a) && isIdeograph(b));
  if (!pair) return false;
  const digit = isAsciiDigit(a) || isAsciiDigit(b);
  return digit ? flags.autoSpaceDN : flags.autoSpaceDE;
}

/**
 * 字 → 断行单元：中西文间距记在左字上；相邻全角标点压掉半个字（两个都在东亚槽位、两字所在 run
 * 都开了字距调整、且文档没关标点字距调整时；r16 / r17）；标出可挤量。
 */
export function buildLineItems(chars: readonly LbChar[], flags: LbItemFlags): LbItem[] {
  const items: LbItem[] = chars.map((c) => ({
    ch: c.ch,
    dom: c.dom,
    width: c.base,
    size: c.size * (c.scale ?? 1),
    auto: 0,
    cap: 0,
    noHang: c.noHang ?? false,
    ...(c.glue ? { glue: true } : {}),
  }));
  for (let i = 0; i + 1 < items.length; i += 1) {
    const a = items[i]!;
    const b = items[i + 1]!;
    if (autoSpaceApplies(a.ch, b.ch, flags)) {
      const space = LB_AUTOSPACE_EM * Math.max(a.size, b.size);
      a.width += space;
      a.auto = space;
    }
    if (!flags.kernPunct || chars[i]!.noKern || chars[i + 1]!.noKern) continue;
    if (
      isClosePunct(a.ch) &&
      (isClosePunct(b.ch) || isOpenPunct(b.ch)) &&
      isEastAsianSlot(a.ch, null)
    ) {
      // 后一个落在西文槽位（如 Times New Roman 粗体引号）时不挤（w_f767873b p29）。
      if (isEastAsianSlot(b.ch, chars[i + 1]!.hint)) a.width -= LB_ADJACENT_SQUEEZE_EM * a.size;
    } else if (isOpenPunct(a.ch) && isOpenPunct(b.ch) && isEastAsianSlot(b.ch, null)) {
      b.width -= LB_ADJACENT_SQUEEZE_EM * b.size;
    }
  }
  for (const item of items) {
    if (
      flags.compress &&
      isSqueezablePunct(item.ch) &&
      item.width > LB_SQUEEZABLE_MIN_EM * item.size
    ) {
      item.cap = LB_PUNCT_CAP_EM * item.size;
    }
  }
  return items;
}
