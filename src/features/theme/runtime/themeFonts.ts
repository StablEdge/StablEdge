/**
 * 主题自带字体（最多 2 个：西文槽 / 其他文字槽）。用固定族名装进 `document.fonts`，
 * 界面字体栈在最前面加上这两个族名；换主题或卸下时删掉旧字形。
 *
 * 西文槽限定 Latin 区段：西文字体通常不带中文，限定之后中文直接落到「其他文字」槽或系统字体，
 * 不会先去西文字体里找一遍。
 */

export const THEME_FONT_FAMILY = {
  latin: "SE Theme Latin",
  other: "SE Theme Other",
} as const;

export type ThemeFontSlot = keyof typeof THEME_FONT_FAMILY;

export const MAX_THEME_FONTS = 2;

/** 基本拉丁、拉丁扩展、通用标点、货币与字母类符号。 */
const LATIN_UNICODE_RANGE =
  "U+0000-024F, U+0259, U+1E00-1EFF, U+2000-206F, U+20A0-20CF, U+2100-214F, U+2190-21FF";

let installed: FontFace[] = [];

export interface ThemeFontSource {
  slot: ThemeFontSlot;
  data: ArrayBuffer;
}

function canUseFontFace(): boolean {
  return typeof FontFace !== "undefined" && typeof document !== "undefined" && !!document.fonts;
}

/**
 * 换上新的一组主题字体；返回实际装上的槽（加载失败的槽跳过）。
 * 先全部加载成功再替换，避免换主题途中界面短暂回落到系统字体又跳回来。
 */
export async function installThemeFonts(
  sources: readonly ThemeFontSource[],
): Promise<ThemeFontSlot[]> {
  if (!canUseFontFace()) return [];
  const next: FontFace[] = [];
  const slots: ThemeFontSlot[] = [];
  for (const source of sources.slice(0, MAX_THEME_FONTS)) {
    try {
      const face = new FontFace(THEME_FONT_FAMILY[source.slot], source.data, {
        display: "swap",
        ...(source.slot === "latin" ? { unicodeRange: LATIN_UNICODE_RANGE } : {}),
      });
      await face.load();
      next.push(face);
      slots.push(source.slot);
    } catch {
      // 字体坏了就当没有这一槽，界面照旧用系统字体。
    }
  }
  uninstallThemeFonts();
  for (const face of next) document.fonts.add(face);
  installed = next;
  return slots;
}

export function uninstallThemeFonts(): void {
  if (!canUseFontFace()) return;
  for (const face of installed) document.fonts.delete(face);
  installed = [];
}

/** 字体栈前缀（含结尾逗号与空格）；没有主题字体时为空串。 */
export function themeFontStackPrefix(slots: readonly ThemeFontSlot[]): string {
  const ordered = (["latin", "other"] as const).filter((slot) => slots.includes(slot));
  return ordered.map((slot) => `"${THEME_FONT_FAMILY[slot]}", `).join("");
}
