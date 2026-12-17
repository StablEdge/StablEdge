/**
 * 对话界面（雾）的共用类名：层次只靠底色，不用描边。
 * 颜色与圆角全部读 index.css 的 --chat-* / --radius-chat-* token，主题自定义只改 token，不改这里。
 */

import { DENSITY_FIXED_CLASS } from "../../../shared/theme/constants";

/** 雾块：审批、提问、方案、清单、终端等需要成块展示的卡片外壳。 */
export const CHAT_BLOCK_CLASS = "overflow-hidden rounded-chat-block bg-chat-block";

/** 雾块里的分隔线（只用在底部操作区上沿）。 */
export const CHAT_BLOCK_DIVIDER_CLASS = "border-chat-divider";

/** 雾块里的嵌套层：代码、输入框、选项。 */
export const CHAT_INSET_CLASS = "rounded-chat-control bg-chat-inset";

/** 雾块内的标题行与正文、底部操作区的内边距。 */
export const CHAT_BLOCK_HEADER_PAD_CLASS = "px-4 pb-1 pt-3";
export const CHAT_BLOCK_HEADER_SOLO_PAD_CLASS = "px-4 py-3";
export const CHAT_BLOCK_BODY_PAD_CLASS = "px-4 pb-3 pt-1";
export const CHAT_BLOCK_FOOTER_PAD_CLASS = "px-4 py-2.5";

const CHAT_BUTTON_BASE_CLASS =
  "inline-flex items-center gap-1.5 whitespace-nowrap rounded-chat-control px-3 py-1 text-caption font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40";

/** 雾块里的三档按钮：主操作 / 次操作 / 弱操作。 */
export const CHAT_BUTTON_PRIMARY_CLASS = `${CHAT_BUTTON_BASE_CLASS} bg-brand text-on-accent hover:bg-brand-hover`;
export const CHAT_BUTTON_SOFT_CLASS = `${CHAT_BUTTON_BASE_CLASS} bg-chat-inset text-fg-secondary hover:bg-chat-hover`;
export const CHAT_BUTTON_GHOST_CLASS = `${CHAT_BUTTON_BASE_CLASS} text-fg-muted hover:bg-chat-hover hover:text-fg-secondary`;
/** 不可撤销的确认（如「确认拒绝」）：实心红，和重置弹窗的确认按钮同色。 */
export const CHAT_BUTTON_DANGER_SOLID_CLASS = `${CHAT_BUTTON_BASE_CLASS} bg-danger text-on-danger hover:opacity-90`;

/** 雾块里的输入框：不描边，聚焦时底色切到 field-focus。 */
export const CHAT_FIELD_CLASS =
  "w-full rounded-chat-control bg-chat-field px-3 py-2 text-body text-fg outline-none transition-colors placeholder:text-fg-subtle focus:bg-chat-field-focus disabled:cursor-default disabled:opacity-70";

/** 包着图标 + 自适应 textarea 的输入框容器，聚焦规则同 CHAT_FIELD_CLASS。 */
export const CHAT_FIELD_WRAP_CLASS =
  "flex items-start gap-2 rounded-chat-control bg-chat-field px-3 py-2 transition-colors focus-within:bg-chat-field-focus";

/** 题号 / 序号徽标：等宽数字。 */
export const CHAT_NUMBER_BADGE_CLASS =
  "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-chat-tag bg-chat-inset px-1 font-mono text-micro font-semibold text-fg-muted tabular-nums";

/** 正文里的弱提示小标签（如“可多选”）。 */
export const CHAT_HINT_TAG_CLASS =
  "inline-block rounded-chat-tag bg-chat-inset px-1.5 py-px align-middle text-micro font-normal text-fg-muted";

/** 雾块标题行里的等宽小标签（域名、变量名等）。 */
export const CHAT_CODE_TAG_CLASS =
  "rounded-chat-tag bg-chat-inset px-1.5 py-0.5 font-mono text-caption text-fg-muted";

/** 雾块标题行：图标 + 标题 + 右侧状态。 */
export const CHAT_BLOCK_HEADER_CLASS = `flex items-center gap-2 ${CHAT_BLOCK_HEADER_PAD_CLASS}`;
/** 雾块底部操作区：上沿一条极淡分隔线。 */
export const CHAT_BLOCK_FOOTER_CLASS = `flex flex-wrap items-center gap-2 border-t ${CHAT_BLOCK_DIVIDER_CLASS} ${CHAT_BLOCK_FOOTER_PAD_CLASS}`;
/** 雾块标题行右侧的状态 / 标签区。 */
export const CHAT_BLOCK_HEADER_TRAIL_CLASS = "ml-auto flex shrink-0 items-center gap-2";
/** 雾块标题行图标、正文提示等的弱化色。 */
export const CHAT_BLOCK_ICON_CLASS = "shrink-0 text-fg-muted";
export const CHAT_BLOCK_TITLE_CLASS = "text-caption font-semibold text-fg-secondary";
/** 雾块里的图标尺寸：标题行 / 按钮内。 */
export const CHAT_BLOCK_ICON_SIZE = 14;
export const CHAT_BUTTON_ICON_SIZE = 12;

/** 清单行（方案步骤、任务清单）：当前项只铺主色浅底，不加左侧竖条。 */
export const CHAT_LIST_ROW_CLASS =
  "flex items-center gap-2.5 px-4 py-2 text-body text-fg-muted transition-colors";
export const CHAT_LIST_ROW_DONE_CLASS = "text-fg-subtle line-through";
export const CHAT_LIST_ROW_NOW_CLASS = "bg-chat-selected font-medium text-fg";
/** 清单行图标色：当前项主色，其余弱化。 */
export const CHAT_LIST_ICON_NOW_CLASS = "shrink-0 text-chat-selected-fg";
export const CHAT_LIST_ICON_CLASS = "shrink-0 text-fg-subtle";
/** 清单行当前项的转圈：系统「减少动画」时不转。 */
export const CHAT_LIST_ICON_SPIN_CLASS = "animate-spin reduce-motion:animate-none";
/** 清单行图标尺寸：主行 / 子行。 */
export const CHAT_LIST_ICON_SIZE = 14;
export const CHAT_LIST_SUB_ICON_SIZE = 12;

/** 雾块内分段（待答问题、前提假设）之间的分隔线。 */
export const CHAT_SECTION_DIVIDER_CLASS = `border-t ${CHAT_BLOCK_DIVIDER_CLASS}`;
/** 分段小标题。 */
export const CHAT_SECTION_LABEL_CLASS = "text-caption text-fg-subtle";

/**
 * 文件新建 / 修改卡：外圈一条柔和细线，diff 贴边铺满、不留内边距，
 * 与标题行之间用同色分隔线。diff 自身不再加圆角，由卡片 overflow-hidden 裁切。
 */
export const CHAT_FILE_CARD_FRAME_CLASS = `border ${CHAT_BLOCK_DIVIDER_CLASS}`;
export const CHAT_DIFF_FRAME_CLASS = "";
/** 只包着迷你 diff（及其离屏占位）：Monaco 按像素算高度，密度钉回 1。 */
export const CHAT_DIFF_HOST_CLASS = `${DENSITY_FIXED_CLASS} border-t ${CHAT_BLOCK_DIVIDER_CLASS}`;
/** 文件卡标题行与可点的文件名。 */
export const CHAT_FILE_HEADER_CLASS =
  "flex w-full items-center gap-2 px-3 py-2 text-caption font-medium text-fg-secondary";
export const CHAT_LINK_TEXT_CLASS = "transition-colors hover:text-chat-selected-fg";
/** 改动统计 +N / -N：灰阶，不用红绿。 */
export const CHAT_DIFF_STAT_ADD_CLASS = "text-fg-muted";
export const CHAT_DIFF_STAT_DEL_CLASS = "text-fg-subtle";
/** 输入框上方「改动文件」面板的 +N / -N：要一眼分清增删，保留红绿。 */
export const CHAT_CHANGE_STAT_ADD_CLASS = "text-success";
export const CHAT_CHANGE_STAT_DEL_CLASS = "text-danger";

/** 选项 / 下拉项：未选中是嵌套层，选中只铺主色浅底，不加线框。 */
export const CHAT_OPTION_CLASS = `${CHAT_INSET_CLASS} transition-colors hover:bg-chat-hover`;
export const CHAT_OPTION_SELECTED_CLASS = "rounded-chat-control bg-chat-selected";

/** 工具调用步骤行：无框文字行，悬停才出现行底。 */
export const CHAT_STEP_ROW_CLASS =
  "-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-2 rounded-chat-control px-2 py-1 text-left text-caption text-fg-muted";
export const CHAT_STEP_ROW_HOVER_CLASS = "transition-colors hover:bg-chat-row-hover";
/** 步骤行展开后的参数 / 结果：行外没有雾块，所以直接用雾块底色。 */
export const CHAT_STEP_DETAIL_CLASS = "mb-1 mt-0.5 rounded-chat-control bg-chat-block px-3 py-2";
