/**
 * 侧栏对话行的对齐网格（用户 11-07 05:20，Q352「子行缩进一级」）。纯常量、不依赖运行时模块：
 * tailwind.config.ts 直接引用它生成 `*-sidebar-*` spacing 档。
 *
 * 网格照抄一级导航（sidebarNavItems：px-3 + 18 宽图标 + gap-3）：
 * - 对话行 / 抽屉头：左内边距 spacing.3，图标格宽 18（16 的图标居中），图标格到文字 spacing.3。
 *   所以导航、抽屉头、对话行的图标中线都在 `pad + 9`，文字起点都在 `2 × pad + 18`。
 * - fork 子分组：容器 margin-left = `pad + 9`（竖线落在父级图标中线上），border-left 1、padding 0；
 *   子行左内边距 = `pad + 9 − 1`，子行图标起点因此正好等于父级文字起点。
 * 根字号 16px 时依次是 12 / 18 / 42 / 21 / 20；pad 用 rem，跟一级导航的 px-3 一起随显示设置缩放。
 *
 * 层级缩进（用户 11-08「每一层都缩进一级」）：步长 = 图标格 + gap = `pad + 18`，
 * 第 n 级行的图标格起点 `indent-n = pad + n × 步长`，所以下一级的图标格正好落在上一级文字起点。
 * 子分组竖线 `rail-n = indent-n + 9`（父行在第 n 级时落在父行图标中线），`fork-rail` 即 rail-0。
 * 用法与 depth 映射见 sidebarRowDepth.ts。
 */

/** 图标格宽度，与一级导航图标（SIDEBAR_NAV_ICON_SIZE）同宽。 */
export const SIDEBAR_ICON_CELL_PX = 18;
/** 抽屉头、对话行里的图标尺寸（字号方案 C：项目 12、对话 14，图标都是 16）。 */
export const SIDEBAR_ROW_ICON_SIZE = 16;
/** fork / 从对话子分组左侧竖线的宽度。 */
export const SIDEBAR_NESTED_RAIL_PX = 1;
/** 行左内边距与图标—文字间距：tailwind spacing.3。 */
const SIDEBAR_ROW_PAD = "0.75rem";

const HALF_CELL_PX = SIDEBAR_ICON_CELL_PX / 2;

/** 第 n 级行的左内边距：pad × (n + 1) + 图标格 × n。 */
function indentAt(level: number): string {
  return `calc(${SIDEBAR_ROW_PAD} * ${level + 1} + ${SIDEBAR_ICON_CELL_PX * level}px)`;
}

/** 父行在第 n 级时子分组竖线的位置：indent-n + 半个图标格。 */
function railAt(level: number): string {
  return `calc(${SIDEBAR_ROW_PAD} * ${level + 1} + ${SIDEBAR_ICON_CELL_PX * level + HALF_CELL_PX}px)`;
}

/** tailwind `theme.extend.spacing` 的侧栏档：`w-sidebar-icon-cell`、`pl-sidebar-title-inset` 等。 */
export const SIDEBAR_ROW_SPACING: Record<string, string> = {
  "sidebar-icon-cell": `${SIDEBAR_ICON_CELL_PX}px`,
  "sidebar-title-inset": `calc(${SIDEBAR_ROW_PAD} * 2 + ${SIDEBAR_ICON_CELL_PX}px)`,
  "sidebar-fork-rail": `calc(${SIDEBAR_ROW_PAD} + ${HALF_CELL_PX}px)`,
  "sidebar-fork-kid": `calc(${SIDEBAR_ROW_PAD} + ${HALF_CELL_PX - SIDEBAR_NESTED_RAIL_PX}px)`,
  "sidebar-indent-1": indentAt(1),
  "sidebar-indent-2": indentAt(2),
  "sidebar-indent-3": indentAt(3),
  "sidebar-rail-1": railAt(1),
  "sidebar-rail-2": railAt(2),
};
