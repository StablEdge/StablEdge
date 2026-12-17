/**
 * 侧栏行的层级（用户 11-08「每一层都缩进一级」）：所有行按 depth 查同一张静态映射表，
 * 各组件不再自写 padding。几何推导见 rowGeometry.ts。
 *
 * - depth 0：抽屉头（项目 / 全局 / CI/CD）与跨项目主从组标题，位置不变。
 * - depth 1：项目根层对话、分组行，以及非项目抽屉里的对话（对话列表默认比抽屉头低一级）。
 * - depth 2：分组里的对话（`SidebarFolderGroup` 给组内列表提供 depth + 1）。
 * - fork / 从对话子行：子分组容器按父行 depth 放竖线（rail），子行固定 `pl-sidebar-fork-kid`，
 *   图标格因此落在 `indent(depth + 1)`，即比父行再缩一级。
 *
 * 对齐规则（用户 11-08 16:09）：同一层里，带图标行的「图标左缘」= 无图标行的「文字左缘」= indent(depth)。
 * 无图标的对话行不渲染图标格（SidebarThreadItem），所以对话行永远只用 SIDEBAR_ROW_INDENT_CLASS；
 * 占不占格只看行的静态类型（threadLeadIcon / iconSlot），状态变化不会让文字左右跳。
 *
 * Context 里存的是「这一列行所在的层级」，没有 Provider 时取 SIDEBAR_LIST_DEFAULT_DEPTH。
 * class 都写成完整字面量，tailwind 才扫得到。
 */
import { createContext, useContext } from "react";

/** 列表行的层级（子行不单独占 depth，靠父行 depth + 子分组容器得到 +1）。 */
export type SidebarRowDepth = 0 | 1 | 2;

/** 抽屉里的对话列表默认比抽屉头低一级。 */
export const SIDEBAR_LIST_DEFAULT_DEPTH: SidebarRowDepth = 1;

export const SidebarRowDepthContext = createContext<SidebarRowDepth>(SIDEBAR_LIST_DEFAULT_DEPTH);

/** 当前行所在的层级。 */
export function useSidebarRowDepth(): SidebarRowDepth {
  return useContext(SidebarRowDepthContext);
}

/** 下一级（分组里的列表）；到最深一级后不再加深。 */
export function childRowDepth(depth: SidebarRowDepth): SidebarRowDepth {
  return depth >= 2 ? 2 : ((depth + 1) as SidebarRowDepth);
}

/** 行左内边距：有图标时是图标格起点，没图标时是文字起点，都是 indent(depth)。 */
export const SIDEBAR_ROW_INDENT_CLASS: Readonly<Record<SidebarRowDepth, string>> = {
  0: "pl-3",
  1: "pl-sidebar-indent-1",
  2: "pl-sidebar-indent-2",
};

/**
 * 没有图标的非对话行（空状态、临时保留提示）：按同一条规则，文字左缘 = 同层图标左缘 = indent(depth)。
 * 与 SIDEBAR_ROW_INDENT_CLASS 同一张表，不另写一套。
 */
export const SIDEBAR_ROW_TEXT_INSET_CLASS: Readonly<Record<SidebarRowDepth, string>> =
  SIDEBAR_ROW_INDENT_CLASS;

/** 子分组容器（fork / 从对话）的竖线位置：父行图标中线。 */
export const SIDEBAR_NESTED_RAIL_CLASS: Readonly<Record<SidebarRowDepth, string>> = {
  0: "ml-sidebar-fork-rail",
  1: "ml-sidebar-rail-1",
  2: "ml-sidebar-rail-2",
};

/** 叠在父行图标格上的绝对定位元素（主对话网络图标钮）的中心：同父行图标中线。 */
export const SIDEBAR_ICON_CENTER_LEFT_CLASS: Readonly<Record<SidebarRowDepth, string>> = {
  0: "left-sidebar-fork-rail",
  1: "left-sidebar-rail-1",
  2: "left-sidebar-rail-2",
};

/** 子分组里的行：竖线右侧的左内边距，图标格起点 = indent(父 depth + 1)。 */
export const SIDEBAR_NESTED_ROW_INDENT_CLASS = "pl-sidebar-fork-kid";

/** 子分组竖线：语义 hairline，宽度见 rowGeometry 的 SIDEBAR_NESTED_RAIL_PX。 */
export const SIDEBAR_NESTED_RAIL_LINE_CLASS = "border-l border-line-hairline";

/**
 * 对话行容器的基础布局（与状态类分开：选中 / 当前 / 菜单打开 / 空闲由调用方另拼）。
 */
export const SIDEBAR_THREAD_ROW_BASE_CLASS =
  "group flex items-center gap-1 w-full rounded-lg transition-colors cursor-pointer";

/**
 * 对话行标题按钮的基础布局：缩进按 depth，子行用竖线右侧的固定缩进。
 * 有无图标用同一个左内边距：无图标行不渲染图标格，文字自然落在图标格起点。
 */
export function sidebarThreadTitleClass(depth: SidebarRowDepth, nested: boolean): string {
  const indent = nested ? SIDEBAR_NESTED_ROW_INDENT_CLASS : SIDEBAR_ROW_INDENT_CLASS[depth];
  return `flex-1 text-left py-2 min-w-0 select-none ${indent}`;
}
