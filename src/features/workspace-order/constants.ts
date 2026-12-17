/** 侧栏项目手动排序（拖动项目标题行）的标记属性与样式常量。 */

/** 侧栏项目列表容器：排序只在同一个容器内的项目行之间进行。 */
export const WORKSPACE_SORT_LIST_ATTR = "data-workspace-sort-list";
/** 一个可排序项目抽屉（整块，含展开的对话）；值为项目 uuid。 */
export const WORKSPACE_SORT_ITEM_ATTR = "data-workspace-sort-item";
/** 项目抽屉的标题行（拖动手柄）；落点以它的竖直中线为界。 */
export const WORKSPACE_SORT_HANDLE_ATTR = "data-workspace-sort-handle";
/** 拖动中的源项目打这个属性，样式用 `data-[sort-source=true]:` 变体。 */
export const WORKSPACE_SORT_SOURCE_ATTR = "data-sort-source";
/** 源项目在拖动中的淡化样式。 */
export const WORKSPACE_SORT_SOURCE_CLASS = "data-[sort-source=true]:opacity-50";

/** 插入线（挂在 body 上的 fixed 元素）的样式：品牌色语义 token。 */
export const WORKSPACE_SORT_LINE_CLASS =
  "pointer-events-none fixed z-modal h-0.5 rounded-full bg-brand";
/** 插入线厚度的一半（px）：线以缝隙为中心画，与 `h-0.5`（2px）对应。 */
export const WORKSPACE_SORT_LINE_HALF_THICKNESS_PX = 1;
/** 插入线的测试标识。 */
export const WORKSPACE_SORT_LINE_TEST_ID = "workspace-sort-line";

/**
 * 拖拽结束后吞掉紧随而来的 click 的窗口（ms）。click 通常与 pointerup 同一轮派发，
 * 留一点余量兼容 WebView 把它排到下一轮任务；人手不可能在这么短的时间里再点一次。
 */
export const SORT_CLICK_SUPPRESS_MS = 100;
/** 取消拖拽的按键。 */
export const SORT_CANCEL_KEY = "Escape";
/** 只响应主键（左键）按下。 */
export const PRIMARY_POINTER_BUTTON = 0;
/** 手柄内这些元素（如 + 按钮）按下时不进入排序。 */
export const SORT_HANDLE_EXCLUDED_SELECTOR = "button, input, textarea";

/** 侧栏里互斥的几种指针拖拽。 */
export const SIDEBAR_DRAG_KIND = {
  /** 对话行拖拽（拖进输入框 / 分组 / 项目根层）。 */
  thread: "thread",
  /** 项目标题行拖拽排序。 */
  workspaceSort: "workspaceSort",
  /** 项目内分组标题行拖拽排序（整组换位）。 */
  folderSort: "folderSort",
} as const;

export type SidebarDragKind = (typeof SIDEBAR_DRAG_KIND)[keyof typeof SIDEBAR_DRAG_KIND];
