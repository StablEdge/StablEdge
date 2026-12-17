/**
 * 聊天下拉面板的统一视觉 token，对齐设计稿 chat-ui-mist-b 的 `.panel` / `.o`：
 * 面板无边框、只靠浮层阴影托起，内衬 4px；选项行自带小圆角，悬停走雾色，选中走主色浅底。
 */
export const CHAT_DROPDOWN_PANEL =
  "rounded-chat-panel bg-surface-overlay p-1 shadow-chat-pop overflow-hidden text-caption";

export const CHAT_DROPDOWN_OPTION =
  "w-full flex items-center gap-2 rounded-chat-control px-2.5 py-1.5 text-left transition-colors font-normal";

export const CHAT_DROPDOWN_OPTION_SELECTED = "bg-chat-selected text-fg font-medium";

/** 选中行被悬停时：底色不变，只加一圈主色内描边，表示「正在指着选中项」。 */
export const CHAT_DROPDOWN_OPTION_SELECTED_HOVER =
  "hover:ring-1 hover:ring-inset hover:ring-chat-selected-fg";

/** 级联列表行的底色：选中项常驻选中底色（悬停加内描边），悬停预览项走雾色。 */
export function cascaderRowTone(selected: boolean, hovered: boolean): string {
  if (selected) return `${CHAT_DROPDOWN_OPTION_SELECTED} ${CHAT_DROPDOWN_OPTION_SELECTED_HOVER}`;
  return hovered ? CHAT_DROPDOWN_OPTION_ACTIVE : CHAT_DROPDOWN_OPTION_HOVER;
}

export const CHAT_DROPDOWN_OPTION_HOVER = "text-fg-muted hover:bg-chat-block hover:text-fg";

/** 级联菜单里“正在展开”的父级行：只给雾色，不给主色，主色留给真正选中的叶子。 */
export const CHAT_DROPDOWN_OPTION_ACTIVE = "bg-chat-block text-fg";

/** 选中行末尾的勾。 */
export const CHAT_DROPDOWN_CHECK = "shrink-0 text-chat-selected-fg";

/** 面板内分组标题（如“技能”“插件”）。 */
export const CHAT_DROPDOWN_SECTION = "px-2.5 pt-1.5 pb-1 text-micro font-medium text-fg-subtle";

/** 面板内分隔线。 */
export const CHAT_DROPDOWN_DIVIDER = "my-1 border-t border-chat-divider";

/**
 * 输入框上沿一排控件（安全 / 模式 / 项目 / 能力 / 用量环）的统一胶囊：定高 h-6，
 * 不让纯图标与带文字的按钮因行高不同而高矮不一。保持 rounded-full（见字体与颜色规范）。
 */
export const CHAT_HEADER_CHIP =
  "flex h-6 items-center gap-1 rounded-full px-2 text-caption font-medium transition-colors";

/** 只换底色不换字色：安全档关闭时的警示色悬停也要保留。 */
export const CHAT_HEADER_CHIP_HOVER = "hover:bg-chat-block";

/** 编辑气泡（sticky 置顶、无实底）里各胶囊的常驻底色，与悬停色一致。 */
export const CHAT_HEADER_CHIP_SOLID = "rounded-full bg-chat-block";
