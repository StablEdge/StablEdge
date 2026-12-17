/**
 * 对话工作区三类内容的标识。
 *
 * 实际排布是一棵可嵌套的 row/column 树（见 `stores/workspaceLayoutTree`）：三类内容
 * 既能左右分也能上下叠，且编辑器可以有多个分屏组各自占一个叶子。这里的枚举只表达
 * 「有哪几类」，供可见性开关、Ctrl+F 分派、标题文案等按类处理。
 */
import { WORKSPACE_PANE_KIND, WORKSPACE_PANE_KIND_ORDER } from "../../stores/workspaceLayoutTree";

export const CHAT_PANE_ID_FILE = WORKSPACE_PANE_KIND.FILE;
export const CHAT_PANE_ID_CONVERSATION = WORKSPACE_PANE_KIND.CONVERSATION;
export const CHAT_PANE_ID_EDITOR = WORKSPACE_PANE_KIND.EDITOR;
export const CHAT_PANE_ID_TERMINAL = WORKSPACE_PANE_KIND.TERMINAL;

export const CHAT_PANE_ORDER = WORKSPACE_PANE_KIND_ORDER;

export type ChatPaneId = (typeof CHAT_PANE_ORDER)[number];

/**
 * 布局树的最外层容器：整块圆角描边，内部由布局树自行递归分割。
 * 圆角、描边宽度与颜色、外阴影读 index.css 的 --radius-pane / --pane-border-* / --pane-shadow。
 */
export const CHAT_WORKSPACE_PANE_FRAME_CLASS =
  "relative flex h-full min-h-0 min-w-0 flex-1 items-stretch overflow-hidden rounded-pane border-pane border-pane-border shadow-pane";
