/**
 * 工具栏字体 / 字号 / 颜色可选项（零魔法值；与 constants.ts 分文件控行数）。
 */

/** 字体族下拉可选项（常见中英文字体）。 */
export const FONT_FAMILY_OPTIONS = [
  "Calibri",
  "Calibri Light",
  "Arial",
  "Times New Roman",
  "Microsoft YaHei",
  "SimSun",
  "SimHei",
  "KaiTi",
  "PingFang SC",
  "Segoe UI",
] as const;

/** 字号下拉可选项（pt）。 */
export const FONT_SIZE_OPTIONS_PT = [
  10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 54, 60, 72, 96,
];

/**
 * 把字体名拼成带 CJK 兜底的 CSS font-family；缺省时回退到主题/无衬线。
 * 始终追加中文黑体兜底，避免中文掉到宋体类衬线。
 */
export function cssFontFamily(name: string | null): string {
  const fallback = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';
  return name ? `"${name}", ${fallback}` : fallback;
}
