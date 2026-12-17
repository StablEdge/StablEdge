/**
 * 负责人面板的样式（语义 token，明暗随主题变量切换）。尺寸照 v13 稿：面板 340 宽，类别行 36 高，
 * 下拉 / 搜索框 / 工作区行 / 对话行 28 高，类别展开区左缩进与单选圆点后的文字对齐。
 */
import { CHIP_CLASS } from "./constants";

/** chip 与旧弹出层同一套交互口径，面板打开时描边用品牌色（稿：`aria-expanded` 时品牌描边）。 */
export const PANEL_CHIP_CLASS = `${CHIP_CLASS} aria-expanded:border-brand-500`;
export const PANEL_CHIP_ICON_CLASS = "shrink-0 text-fg-secondary group-disabled:text-fg-subtle";
/** 负责的同事已离开企业：名字照常显示，后面跟一个小字标注。 */
export const PANEL_LEFT_TAG_CLASS = "shrink-0 text-micro text-fg-subtle";

/** 详情右栏负责人的值：chip 在上，「工作区 · 模型」小字在下；行标题由右栏人员组给。 */
export const DETAIL_CELL_CLASS = "flex min-w-0 flex-1 flex-col items-start gap-1";

/** 右栏 chip 下方的「工作区 · 模型」小字。 */
export const PANEL_PLACEMENT_CLASS = "max-w-full truncate text-micro text-fg-subtle";

/** 宽 340px（稿）；写成 rem，不新增任意像素值（皮肤常量化棘轮）。 */
export const PANEL_CLASS =
  "flex w-[21.25rem] flex-col overflow-y-auto rounded-lg border border-line bg-surface-overlay p-2 text-caption text-fg shadow-xl";

/** 类别之间一条分隔线（第一个类别上方不画）。 */
export const PANEL_OPTION_CLASS = "border-t border-line first:border-t-0";
export const PANEL_OPTION_HEAD_CLASS =
  "flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-fg outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-focus aria-checked:font-medium";
/** 单选圆点：未选是细描边圆圈，选中是品牌色粗描边（中间留白即「点」）。 */
export const PANEL_RADIO_CLASS = "size-3.5 shrink-0 rounded-full border-[1.5px] border-fg-subtle";
export const PANEL_RADIO_ON_CLASS = "size-3.5 shrink-0 rounded-full border-4 border-brand-500";
export const PANEL_OPTION_BODY_CLASS = "pb-3 pl-8 pr-2 pt-1";

/** 新对话的「工作区 / 模型」两行表单：左列键名固定宽，右列下拉撑满。 */
export const PANEL_FORM_CLASS =
  "m-0 grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2";
export const PANEL_FORM_KEY_CLASS = "text-fg-muted";
export const PANEL_FORM_VALUE_CLASS = "m-0 min-w-0";
export const PANEL_SELECT_CLASS =
  "h-7 w-full min-w-0 truncate rounded-md border border-line bg-surface-elevated px-2 text-caption text-fg outline-none focus:border-brand-400";
export const PANEL_SEARCH_CLASS =
  "h-7 w-full rounded-md border border-line bg-surface-elevated px-2 text-caption text-fg outline-none placeholder:text-fg-subtle focus:border-brand-400";

/** 已有对话：工作区分组头（可折叠）与对话行。 */
export const PANEL_GROUP_LIST_CLASS = "mt-2";
export const PANEL_GROUP_HEAD_CLASS =
  "flex h-7 w-full items-center gap-1 rounded-md px-1 text-left text-fg-muted outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-focus";
export const PANEL_GROUP_NAME_CLASS = "min-w-0 truncate font-medium text-fg";
export const PANEL_GROUP_TAG_CLASS = "ml-1 shrink-0 text-micro text-fg-subtle";
export const PANEL_GROUP_COUNT_CLASS = "ml-auto shrink-0 tabular-nums text-fg-secondary";
export const PANEL_THREAD_LIST_CLASS = "m-0 list-none pb-1";
/** 可选的一行（对话 / 同事）：选中时抬底色、加粗。对话行比组头多缩进一级。 */
export const PANEL_ROW_CLASS =
  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-1 text-left text-fg-secondary outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-focus aria-selected:bg-surface-hover aria-selected:font-medium aria-selected:text-fg";
export const PANEL_THREAD_ROW_CLASS = `${PANEL_ROW_CLASS} pl-5`;
export const PANEL_THREAD_TITLE_CLASS = "min-w-0 flex-1 truncate";
export const PANEL_THREAD_TIME_CLASS = "shrink-0 font-normal tabular-nums text-fg-subtle";
/** 「其余 N 条」：行内文字按钮，与对话行同样缩进。 */
export const PANEL_MORE_CLASS =
  "ml-5 h-7 rounded-md px-1 text-left text-fg-secondary outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus";

export const PANEL_NOTE_CLASS = "mt-2 text-micro text-fg-subtle";
export const PANEL_LEFT_NOTE_CLASS =
  "mt-2 flex min-w-0 items-center gap-1 text-caption text-fg-muted";
export const PANEL_EMPTY_CLASS = "mt-2 px-1 text-caption text-fg-muted";
export const PANEL_ALERT_CLASS = "mt-2 text-micro text-danger";

export const PANEL_FOOTER_CLASS = "mt-1 flex shrink-0 items-center gap-2 border-t border-line pt-2";
export const PANEL_FOOTER_SPACER_CLASS = "flex-1";
