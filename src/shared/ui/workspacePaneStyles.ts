/**
 * 子工作区统一的不透明表面；具体冷灰深度由根节点的
 * `data-workspace-pane-kind` 在 index.css 中决定，外框与分隔线仍由父容器负责。
 */
export const WORKSPACE_PANE_FRAME_CLASS = "workspace-pane bg-surface text-fg";

/**
 * 落在布局树某个叶子里的内容根节点：铺满槽位分给它的宽高。
 *
 * 槽位是 flex 容器，flex item 默认 `width: auto` 会缩到内容宽，所以横向必须显式
 * `w-full`——少了它，分屏就只有内容那么宽，右侧露出容器底色。`min-w-0` / `min-h-0`
 * 允许内容被压到其固有尺寸以下（否则长文件名之类会把分屏顶宽、拖不小）。
 */
export const WORKSPACE_PANE_FILL_CLASS =
  "flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden";

/**
 * 编辑器分屏标签条右侧的图标按钮（查找 / 新建 / 拆分 / 固定种类 / 关闭分屏）。
 *
 * 与工作区标题头按钮同尺寸，但禁用态更淡且不响应悬停——标签条上并排按钮较多，
 * 不可用项需要一眼可辨。
 */
export const EDITOR_TAB_BAR_ICON_BUTTON_CLASS = [
  "flex h-8 w-8 shrink-0 items-center justify-center rounded-button",
  "text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary",
  "disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-fg-muted",
].join(" ");

const WORKSPACE_HEADER_ICON_BUTTON_TONE = [
  "items-center justify-center rounded-button",
  "text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary",
  "disabled:opacity-40",
].join(" ");

/** 工作区标题头右侧的动作图标按钮（刷新 / 搜索 / 打开目录等），尺寸与标题头等高。 */
export const WORKSPACE_HEADER_ICON_BUTTON_CLASS = `flex h-8 w-8 ${WORKSPACE_HEADER_ICON_BUTTON_TONE}`;

/**
 * 窄栏标题头的动作按钮：所在 `@container` 不足 280px 时缩到 24px，把宽度让给标题，
 * 免得项目名被挤成一两个字（U-14）。外层必须带 `@container`。
 */
export const WORKSPACE_HEADER_ICON_BUTTON_NARROW_CLASS = `flex h-6 w-6 @[280px]:h-8 @[280px]:w-8 ${WORKSPACE_HEADER_ICON_BUTTON_TONE}`;
