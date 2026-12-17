/**
 * 主题有没有设 AI 回复底板：决定对话区面纱下限能否放宽（见 themeRegions 的 REGION_VEIL_FLOOR_WITH_PANEL）。
 *
 * 区块背景不分明暗，所以明暗两套都要设成看得见的颜色才算；只设一套时另一套的正文仍要靠面纱托底。
 * 只认直写的十六进制、rgb()/rgba()、hsl()/hsla()：`var()`、`color-mix` 不展开，按没设处理，
 * 下限不放宽（宁可遮罩厚一点）。规则与宿主 theme/tokens.rs 的 has_assistant_panel 一致。
 */
import type { ModeTokens } from "../../../generated/commands";

export const ASSISTANT_PANEL_BG_TOKEN = "--assistant-message-bg";

const TRANSPARENT = "transparent";
/** 同宿主颜色语法：#rgb、#rrggbb、#rrggbbaa（不收 #rgba）。 */
const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const HEX_WITH_ALPHA_LENGTH = 8;
const HEX_ALPHA_START = 6;
const CHANNEL_FN = /^(?:rgba?|hsla?)\(([^()]*)\)$/i;
const HEX_RADIX = 16;
const HEX_BYTE_MAX = 255;
const PERCENT_FULL = 100;
/** 不带不透明度分量的颜色函数参数个数（rgb 三个通道 / hsl 色相饱和亮度）。 */
const CHANNEL_COUNT = 3;

function parseAlpha(raw: string): number | null {
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return null;
  return raw.trim().endsWith("%") ? value / PERCENT_FULL : value;
}

/** 直写颜色的不透明度（0～1）；引用、混色等认不出的写法返回 null。 */
export function literalColorAlpha(raw: string): number | null {
  const value = raw.trim().toLowerCase();
  if (value === TRANSPARENT) return 0;
  const hex = HEX_COLOR.exec(value)?.[1];
  if (hex) {
    if (hex.length !== HEX_WITH_ALPHA_LENGTH) return 1;
    return Number.parseInt(hex.slice(HEX_ALPHA_START), HEX_RADIX) / HEX_BYTE_MAX;
  }
  const args = CHANNEL_FN.exec(value)?.[1];
  if (args === undefined) return null;
  const [channels, slashAlpha] = args.split("/");
  const parts = channels.split(/[\s,]+/).filter(Boolean);
  const alphaRaw = slashAlpha ?? parts[CHANNEL_COUNT];
  return alphaRaw === undefined ? 1 : parseAlpha(alphaRaw);
}

function visible(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const alpha = literalColorAlpha(value);
  return alpha !== null && alpha > 0;
}

/** 明暗两套的 `--assistant-message-bg` 都是不透明度 > 0 的直写颜色。 */
export function hasAssistantPanel(tokens: ModeTokens | null | undefined): boolean {
  if (!tokens) return false;
  // 宿主序列化时空的一套整个省掉，运行期可能拿不到 light / dark。
  const modes: Array<Partial<Record<string, unknown>> | undefined> = [tokens.light, tokens.dark];
  return modes.every((mode) => visible(mode?.[ASSISTANT_PANEL_BG_TOKEN]));
}
