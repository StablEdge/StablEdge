import { SELECTION_SELECTED_CLASS } from "../../../shared/ui/selection";

/** 多选选中的对话行：通用多选态样式，优先于当前对话 / 悬停样式。 */
export const SIDEBAR_THREAD_ROW_SELECTED_CLASS = SELECTION_SELECTED_CLASS;

/** 单击这个容器里的空白处即取消多选。 */
export const SIDEBAR_SELECTION_AREA_SELECTOR = '[data-testid="chat-sidebar-scroll"]';

/** 对话行：点在上面不算空白处（交给行自己的点击处理）。 */
export const SIDEBAR_THREAD_ROW_SELECTOR = '[data-testid="sidebar-thread-item"]';

/** 一个选区范围对应的抽屉内容区：Shift 区间只在它里面按显示顺序取行。 */
export const SIDEBAR_SELECTION_SCOPE_SELECTOR = '[data-testid="workspace-drawer-body"]';

/** 右键菜单图标尺寸，与 `threadMenuEntries` 一致。 */
export const SELECTION_MENU_ICON_SIZE = 13;
