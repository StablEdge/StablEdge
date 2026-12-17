/**
 * 「当前项目整块高亮」（0.4.7 设计稿 project-ui §1）：当前对话所在的整个抽屉（标题行 + 展开的列表）
 * 铺一层块底加一圈发丝描边，块里的当前对话换成浮起的卡片，块内行悬停再叠一层。
 *
 * - `SidebarActiveDrawerContext`：ChatSidebar 按 `drawerKeyForThread` 算出的当前抽屉 key；
 *   抽屉拿自己的 key（项目即 uuid，全局 / CI/CD 等传常量 key）比对。
 * - `SidebarCurrentBlockContext`：抽屉告诉块里的行「我在当前块里」，行据此换选中 / 悬停 class。
 *
 * 块向两侧各外扩 3px（`-mx` + 等量 `px`）：选中卡片不顶到描边，块里所有行（对话、分组、fork、
 * 加载更多）的几何一律不动，图标与文字仍和一级导航同列。外扩落在侧栏 gutter 里，不会被裁掉。
 */
import { createContext, useContext } from "react";

export const SidebarActiveDrawerContext = createContext<string | null>(null);

export const SidebarCurrentBlockContext = createContext(false);

/** 这一行是否在当前项目块里。 */
export function useInCurrentBlock(): boolean {
  return useContext(SidebarCurrentBlockContext);
}

/** 抽屉外层：块底 + 内描边，两侧外扩 3px。圆角沿用抽屉本身的 rounded-lg。 */
export const SIDEBAR_DRAWER_CURRENT_CLASS =
  "-mx-[3px] px-[3px] bg-sidebar-current ring-1 ring-inset ring-sidebar-current-ring";
/** 块里展开的列表底部多留一点，最后一行不贴着描边。 */
export const SIDEBAR_DRAWER_BODY_CURRENT_CLASS = "pb-1.5";
/** 块里的抽屉标题行：字提到 `--sidebar-fg`、不透明，悬停叠块内悬停层。 */
export const SIDEBAR_DRAWER_HEADER_CURRENT_CLASS =
  "text-sidebar hover:text-sidebar hover:bg-sidebar-current-row-hover";
/** 块里的当前对话：浅色白卡片浮起，深色沿用 surface-active（token 见 index.css）。 */
export const SIDEBAR_THREAD_ROW_ACTIVE_IN_BLOCK_CLASS =
  "bg-sidebar-current-thread shadow-sidebar-current-thread text-sidebar font-medium";
/** 块里的其它对话：悬停叠块内悬停层，与块底、当前对话三者分得开。 */
export const SIDEBAR_THREAD_ROW_IDLE_IN_BLOCK_CLASS =
  "text-fg-history-inactive hover:text-sidebar hover:bg-sidebar-current-row-hover";
