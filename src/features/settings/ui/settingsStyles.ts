import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import {
  FIELD_CONTROL_TRIGGER_AUTO_WIDTH_CLASS,
  FIELD_CONTROL_TRIGGER_CLASS,
} from "../../../shared/ui/fieldControlStyles";

/**
 * 设置页共享视觉 token（对齐「雾」）：不描边，只靠底色分层——小节 block、行内控件 inset、
 * 行间 divider 细线；按钮只有主 / 次 / 弱三档，危险操作浅红底红字，确认弹窗里的确认按钮才实心红底。
 */

/** 右侧内容区面板。当前 SettingsPage 未引用，保留给组合层。 */
export const SETTINGS_PANEL_CLASS =
  "min-w-0 flex-1 rounded-chat-panel bg-chat-block p-6 transition-colors duration-300";

/** 分组列表容器：雾块底色 + 行间细线，不描边。 */
export const SETTINGS_LIST_CLASS =
  "divide-y divide-chat-divider overflow-hidden rounded-chat-block bg-chat-block transition-colors duration-300";

/** 右侧控件统一宽度（与模型选择下拉一致）。 */
export const SETTINGS_CONTROL_WIDTH = "w-[12rem]";

/** 字段型控件（下拉 / 级联 / 输入框边框），明暗随语义 token 切换。含 `w-full`。 */
export const SETTINGS_FIELD_CONTROL_CLASS = FIELD_CONTROL_TRIGGER_CLASS;

/**
 * 和单位、按钮同排的数字输入框宽度：放得下 4 位数加内边距。必须是固定宽度且不收缩——
 * 槽位只有 `SETTINGS_CONTROL_WIDTH` 宽，用 `min-w-0 flex-1` 会被同排按钮挤到 0（P-028）。
 */
export const SETTINGS_NUMBER_INPUT_WIDTH = "w-16";

/** 同排数字输入框：字段外观 + 固定宽度 + 不收缩（不含 `w-full`）。 */
export const SETTINGS_NUMBER_INPUT_CLASS = `${FIELD_CONTROL_TRIGGER_AUTO_WIDTH_CLASS} ${SETTINGS_NUMBER_INPUT_WIDTH}`;

/** 行内操作按钮（次档 soft）；含 `w-full`，只用于固定宽度槽位内。 */
export const SETTINGS_ACTION_BUTTON_CLASS = `${CHAT_BUTTON_SOFT_CLASS} w-full justify-center py-1.5`;

/** 直接摆在自定义行里的操作按钮（次档 soft）：按内容宽度，不挤压同行文字。 */
export const SETTINGS_INLINE_ACTION_BUTTON_CLASS = `${CHAT_BUTTON_SOFT_CLASS} shrink-0 justify-center py-1.5`;

/** 主档：一个区域里最多一个（如「保存」「创建」）。 */
export const SETTINGS_PRIMARY_BUTTON_CLASS = `${CHAT_BUTTON_PRIMARY_CLASS} shrink-0 justify-center py-1.5`;

/** 弱档：取消、撤销、「+」等次要动作。 */
export const SETTINGS_GHOST_BUTTON_CLASS = `${CHAT_BUTTON_GHOST_CLASS} shrink-0 justify-center`;

/** 不可恢复操作的入口（L13）：浅红底红字，按内容宽度；实心红底只在确认弹窗里。 */
export const SETTINGS_DANGER_BUTTON_CLASS =
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-chat-control bg-danger-soft px-3 py-1.5 text-caption font-medium text-danger transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40";

/** 同上，放在 `SettingsControlRow` 固定宽度槽位里用（占满槽位）。 */
export const SETTINGS_DANGER_SLOT_BUTTON_CLASS = `${SETTINGS_DANGER_BUTTON_CLASS} w-full`;

/** 链接档：文字链接 / 跳转一律主色。 */
export const SETTINGS_LINK_BUTTON_CLASS =
  "inline-flex items-center gap-1 text-caption text-brand transition-colors hover:text-brand-hover hover:underline disabled:cursor-not-allowed disabled:opacity-40";

/** 分组下方的次要说明文字（如关于页的字体声明），与状态提示位同一套字号与颜色。 */
export const SETTINGS_FOOTNOTE_CLASS = "px-1 text-caption text-fg-subtle";

/** Tab 根容器统一间距。 */
export const SETTINGS_TAB_CLASS = "space-y-6";
