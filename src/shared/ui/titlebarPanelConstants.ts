/**
 * 标题栏下拉面板（消息、待办等）的共用外壳常量。
 */
import { SURFACE_SIZE_CLASS } from "./modalConstants";

/** 面板宽度：取消息面板定稿值（即 AppModal form 档 560），消息与待办共用，不另造尺寸。 */
export const TITLEBAR_PANEL_WIDTH_CLASS = SURFACE_SIZE_CLASS.form.width;

/** 面板与触发按钮的间距、离窗口边缘的最小留白（与共享弹层壳默认值一致）。 */
export const TITLEBAR_PANEL_OFFSET = 8;
export const TITLEBAR_PANEL_BOUNDARY_PADDING = 10;

/**
 * 「雾」浮层表面（与对话下拉 CHAT_DROPDOWN_PANEL 同源）：不描边，只靠浮层底色 + 浮层阴影托起；
 * 暗色下 shadow-chat-pop 自带一圈极淡的浅色描边代替边框。消息、待办两个标题栏面板共用。
 */
export const TITLEBAR_PANEL_SURFACE_CLASS = "rounded-chat-panel bg-surface-overlay shadow-chat-pop";

/** 面板表面：雾浮层表面；窗口变窄时按可用宽度收缩。 */
export const TITLEBAR_PANEL_CLASS = `sd-system-ui flex max-w-[var(--overlay-available-width)] flex-col overflow-hidden ${TITLEBAR_PANEL_SURFACE_CLASS} ${TITLEBAR_PANEL_WIDTH_CLASS}`;
