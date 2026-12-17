/** 节点图编辑器顶栏与 AI 搭建浮窗头部的样式常量（设计稿 release-draft-0.4.5/AI搭建按钮打开态-UIUX.html）。 */

/** 顶栏按钮统一的键盘焦点环：不写的话 WebView2 会画自带的 1px 焦点框，深色下是一道白边。 */
export const GRAPH_TOOLBAR_FOCUS_CLASS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus";

/** 顶栏描边按钮（测试运行 / 自动排列 / AI 搭建）的外形。 */
export const GRAPH_TOOLBAR_BUTTON_CLASS = `flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-caption transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${GRAPH_TOOLBAR_FOCUS_CLASS}`;
export const GRAPH_TOOLBAR_BUTTON_IDLE_CLASS = "text-fg-muted hover:bg-surface-hover";
/** 开关型按钮打开时：和页签、筛选 chip 的选中态一致，不用品牌色，免得和「保存」抢。 */
export const GRAPH_TOOLBAR_BUTTON_ON_CLASS = "bg-surface-active text-fg hover:bg-surface-hover";

export const GRAPH_TOOLBAR_CANCEL_CLASS = `rounded-lg border border-line px-3.5 py-1.5 text-caption text-fg-muted hover:bg-surface-hover transition-colors ${GRAPH_TOOLBAR_FOCUS_CLASS}`;

/**
 * 浮窗头部：拖拽区，比外壳（surface-overlay）压一档。
 * 里面的 WorkspaceHeader 带全局类 .workspace-pane-header，自己按 --workspace-pane-chrome 画底色；
 * 浮窗 portal 到 body 拿不到工作区给的这个变量，会退回 --surface，深色下成了一条和画布同色的黑带。
 * 所以在这一层把变量指到 chat-block，让头部和暂停提示条（同为 chat-block）连成一块。
 */
export const BUILDER_FLOATING_HEADER_CLASS =
  "cursor-move bg-chat-block [--workspace-pane-chrome:var(--chat-block-bg)]";
