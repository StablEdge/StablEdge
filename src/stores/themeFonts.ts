/**
 * 界面字号档位与界面字体预设：常量、校验与持久化迁移。
 * 从 `themeStore.ts` 按职责拆出，`themeStore` 原样 re-export，import 路径不变。
 */
import { isLinuxHost } from "../platform/hostPlatform";
import { FONT_SANS_VAR_REF } from "../shared/theme/harmonyFont";

export const FONT_SIZE_OPTIONS = [
  { key: "xs", px: 12 },
  { key: "sm", px: 13 },
  { key: "base", px: 14 },
  { key: "md", px: 15 },
  { key: "lg", px: 16 },
  { key: "xl", px: 17 },
  { key: "2xl", px: 18 },
  { key: "3xl", px: 19 },
  { key: "4xl", px: 20 },
  { key: "5xl", px: 21 },
] as const;

export type FontSizeKey = (typeof FONT_SIZE_OPTIONS)[number]["key"];

/** 默认档：15px，从小到大第 4 档。 */
export const DEFAULT_FONT_SIZE: FontSizeKey = "md";

export function isFontSizeKey(value: unknown): value is FontSizeKey {
  return FONT_SIZE_OPTIONS.some((option) => option.key === value);
}

/** 持久化里读出的字号档：认识的 key 原样保留（含 7 档时代的旧值），其余回到默认档。 */
export function resolveFontSize(value: unknown): FontSizeKey {
  return isFontSizeKey(value) ? value : DEFAULT_FONT_SIZE;
}

/** 默认界面字体：取值是 `--font-sans`，由界面语言决定字体栈（简中 / 英文首选鸿蒙，见 shared/theme/harmonyFont）。 */
export const FONT_FAMILY_HARMONY = "harmony";

export const FONT_FAMILY_OPTIONS = [
  { key: FONT_FAMILY_HARMONY, value: FONT_SANS_VAR_REF },
  { key: "system", value: "system-ui, sans-serif" },
  { key: "yahei", value: "'Microsoft YaHei', sans-serif" },
  { key: "pingfang", value: "'PingFang SC', sans-serif" },
  { key: "noto", value: "'Noto Sans SC', sans-serif" },
  { key: "inter", value: "'Inter', system-ui, sans-serif" },
  { key: "simsun", value: "SimSun, serif" },
  { key: "kaiti", value: "KaiTi, serif" },
] as const;

export type FontFamilyKey = (typeof FONT_FAMILY_OPTIONS)[number]["key"];
type FontFamilyOption = (typeof FONT_FAMILY_OPTIONS)[number];

/** Linux 上不列的预设：微软雅黑是 Windows 自带字体，Linux 上选了也只会退回系统无衬线。 */
const LINUX_UNLISTED_FONT_FAMILIES: readonly FontFamilyKey[] = ["yahei"];

/**
 * 字体下拉里列哪些预设；`linux` 不传按本机判定。只管列不列，不改存着的值：
 * Linux 上存的正好是不列的那一项（比如从 Windows 带过来的）时照旧列出它，
 * 下拉显示它的名字而不是裸 key；用户改选别的以后它就不再出现。
 */
export function fontFamilyOptionsForHost(
  current: string,
  linux: boolean = isLinuxHost(),
): readonly FontFamilyOption[] {
  if (!linux) return FONT_FAMILY_OPTIONS;
  return FONT_FAMILY_OPTIONS.filter(
    (option) => option.key === current || !LINUX_UNLISTED_FONT_FAMILIES.includes(option.key),
  );
}

export function getFontSizePx(key: FontSizeKey): number {
  return FONT_SIZE_OPTIONS.find((o) => o.key === key)?.px ?? 15;
}

export function isFontFamilyKey(value: unknown): value is FontFamilyKey {
  return FONT_FAMILY_OPTIONS.some((option) => option.key === value);
}

export function getFontFamilyValue(key: FontFamilyKey): string {
  return FONT_FAMILY_OPTIONS.find((o) => o.key === key)?.value ?? "system-ui, sans-serif";
}

/**
 * 默认字体的迁移版本，存在 `theme-storage` 的 `fontDefaultRevision`。
 * 1 = 0.4.5 把默认字体从平台字体（苹方 / 思源黑体）换成鸿蒙。
 */
export const FONT_DEFAULT_REVISION = 1;
export const FONT_DEFAULT_REVISION_KEY = "fontDefaultRevision";

/** 0.4.5 之前没选过字体时的默认值：macOS 用苹方，其他系统用思源黑体。 */
export const LEGACY_MAC_DEFAULT_FONT_FAMILY: FontFamilyKey = "pingfang";
export const LEGACY_DEFAULT_FONT_FAMILY: FontFamilyKey = "noto";
const MAC_PLATFORM_MARKER = "mac";

function currentPlatform(): string {
  return typeof navigator === "undefined" ? "" : navigator.platform;
}

export function getLegacyDefaultFontFamily(platform: string = currentPlatform()): FontFamilyKey {
  return platform.toLowerCase().includes(MAC_PLATFORM_MARKER)
    ? LEGACY_MAC_DEFAULT_FONT_FAMILY
    : LEGACY_DEFAULT_FONT_FAMILY;
}

/** 没选过字体时的默认值：鸿蒙（实际字体栈按界面语言取）。 */
export function getDefaultFontFamily(): FontFamilyKey {
  return FONT_FAMILY_HARMONY;
}

/**
 * 持久化里的界面字体 → 当前字体与迁移版本。
 * - 丢掉旧版本里手填的「自定义」选项：自定义字体归账号所有，记录在 `useCustomFontStore`。
 * - 一次性迁移：还没迁移过、且存的是本平台的旧默认值，按「没选过」处理，换成鸿蒙。
 *   zustand persist 每次写回全部字段，旧默认值和手选的同名字体分不开，用户 11-08 拍板按默认值迁。
 *   迁移后写上版本号，之后用户再选任何字体（包括旧默认值）都不再动。
 */
export function normalizePersistedFont(
  saved: { fontFamily?: unknown; [FONT_DEFAULT_REVISION_KEY]?: unknown },
  platform: string = currentPlatform(),
): { fontFamily: FontFamilyKey; fontDefaultRevision: number } {
  const migrated = saved[FONT_DEFAULT_REVISION_KEY] === FONT_DEFAULT_REVISION;
  const legacyDefault = saved.fontFamily === getLegacyDefaultFontFamily(platform);
  const fontFamily =
    isFontFamilyKey(saved.fontFamily) && (migrated || !legacyDefault)
      ? saved.fontFamily
      : getDefaultFontFamily();
  return { fontFamily, fontDefaultRevision: FONT_DEFAULT_REVISION };
}
