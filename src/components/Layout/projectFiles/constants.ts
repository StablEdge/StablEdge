import { tWorkspace } from "../../../i18n/t";

/**
 * 项目文件面板的字面量常量（单一来源）。
 *
 * 面板尺寸由对话工作区的布局树分配（见 `workspaceLayoutTree`），本模块只提供最小
 * 宽度等阈值，不再自己持有宽度偏好。
 */

/** 面板默认 / 最小宽度（px）。默认值只用于把旧版像素偏好迁移成布局树比例。 */
export const PANEL_DEFAULT_WIDTH = 240;
export const PANEL_MIN_WIDTH = 160;

export const OFFICE_VERSION_EXTENSIONS = [".docx", ".xlsx", ".pptx"] as const;

/**
 * 中间对话区的最小宽度（px）。布局树在拖动任一分隔条时按此值夹取比例，
 * 不得把对话区挤压到此值以下，避免其横向溢出与输入区按钮重叠。
 * 中间对话容器以 `data-conversation-pane` 标记，供其它逻辑定位。
 */
export const CONVERSATION_MIN_WIDTH = 540;

/** 文件树每层缩进（px）。 */
export const TREE_INDENT_STEP = 12;

/** 文件树行的左侧基准内边距（px）。 */
export const TREE_BASE_PADDING = 8;

/** 行内"展开箭头 + 文件图标"列的近似宽度（px）；用于让空态/错误文本与子项名称左对齐。 */
export const TREE_ICON_COLUMN_WIDTH = 22;

/**
 * 文件树节点的持久选中态背景类（点击后高亮，区别于悬停）。与悬停态共存：
 * 选中行保持高亮，悬停其它行仍有反馈。
 */
export const TREE_SELECTED_CLASS = "bg-surface-row-selected text-sidebar-active";

/**
 * 文件树状态徽标（error/warning/diff）的视觉映射，单一来源，避免在
 * `FileTreeNode.tsx` 散落 class / 文案字面量。颜色走语义 token（明暗自适应）。
 */
export const TREE_STATUS_TEXT_CLASS = {
  error: "text-danger",
  warning: "text-warning",
  diff: "text-info",
} as const;

export const TREE_STATUS_DOT_CLASS = {
  error: "bg-danger",
  warning: "bg-warning",
  diff: "bg-info",
} as const;

/**
 * 树内拖拽移动确认文案构造（单一来源）。`count > 1` 时用"等 N 项"概述。
 * `destLabel` 由调用方按目标目录名 / 根目录名传入。
 */
export function moveConfirmMessage(firstName: string, count: number, destLabel: string): string {
  return count > 1
    ? tWorkspace("files.move.confirmMany", { firstName, count, destLabel })
    : tWorkspace("files.move.confirmOne", { firstName, destLabel });
}
