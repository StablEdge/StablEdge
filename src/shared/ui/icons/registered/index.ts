/**
 * 登记表汇总：按首字母分段的登记文件在这里合成一张表。导出名就是图标名，
 * THEMEABLE_ICON_NAMES 直接取自这张表，宿主校验用的 protocol/theme/icon-names.json
 * 由 scripts/theme-icons-codegen.mjs 从同一批文件生成。
 */
import * as iconsAC from "./iconsAC";
import * as iconsCustom from "./iconsCustom";
import * as iconsDL from "./iconsDL";
import * as iconsMR from "./iconsMR";
import * as iconsSZ from "./iconsSZ";

export * from "./iconsAC";
export * from "./iconsCustom";
export * from "./iconsDL";
export * from "./iconsMR";
export * from "./iconsSZ";

const REGISTERED = { ...iconsAC, ...iconsDL, ...iconsMR, ...iconsSZ, ...iconsCustom };

export type ThemeableIconName = keyof typeof REGISTERED;

/** 主题 manifest `icons.byName` 允许的全部键（按码位排序），P4 与宿主校验用。 */
export const THEMEABLE_ICON_NAMES: readonly ThemeableIconName[] = Object.freeze(
  (Object.keys(REGISTERED) as ThemeableIconName[]).sort(),
);
