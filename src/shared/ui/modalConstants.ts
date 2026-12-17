/** 系统模态层统一样式；集中声明以避免各业务域复制层级与遮罩字面量。 */

export type AppModalVariant = "compact" | "form" | "workspace";

/**
 * `AppModal` 各档尺寸，值是 tailwind.config 里登记的语义尺寸（modal-sm / modal-form / modal-lg）；
 * 非模态浮层（如标题栏「消息」「待办」面板用 form 宽）也从这里取，不另造尺寸。
 */
export const SURFACE_SIZE_CLASS: Readonly<
  Record<AppModalVariant, { width: string; height: string }>
> = {
  compact: { width: "w-modal-sm", height: "" },
  form: { width: "w-modal-form", height: "" },
  workspace: { width: "w-modal-lg", height: "h-modal-lg" },
};

/**
 * 下拉 / 级联 / 右键菜单的层级，必须高于 `z-modal`（100）：弹窗里的选择器也 portal 到
 * body，低于弹窗就会整块压在遮罩后面。
 */
export const POPOVER_Z_INDEX = 110;

/**
 * 遮罩铺满窗口，但卡片只排在标题栏以下：`CustomTitlebar` 高 `h-9`、层级 `z-[200]`，盖在弹窗
 * 之上（窗口控件在弹窗打开时仍要能点）。`pt-9` 让出这一条，卡片用 `max-h-full` 封顶在剩下
 * 的高度里——按 vh 封顶的话，矮窗口里 4vh 的上边距比标题栏还窄，卡片顶部就钻到标题栏下面。
 */
export const MODAL_OVERLAY_CLASS =
  "sd-system-ui fixed inset-0 flex items-center justify-center bg-scrim pb-4 pt-9 backdrop-blur-overlay";

/** 默认层级；从更高的全屏浮层（如媒体查看器）里弹出的确认框由调用方传更高的层级。 */
export const MODAL_LAYER_CLASS = "z-modal";

/**
 * 浮层之上的弹窗层级（如消息浮层里的审批确认）：必须高于 `POPOVER_Z_INDEX`，否则浮层浮在
 * 遮罩上面不被虚化。值登记在 tailwind.config 的 zIndex `modal-raised`，与下面的 class 成对。
 */
export const MODAL_ABOVE_POPOVER_Z_INDEX = 120;
export const MODAL_ABOVE_POPOVER_LAYER_CLASS = "z-modal-raised";

/** 浮层之上的弹窗里再打开的下拉 / 菜单：高于 `MODAL_ABOVE_POPOVER_Z_INDEX`。 */
export const POPOVER_RAISED_Z_INDEX = 130;

/**
 * 弹窗卡片表面：整张卡只有一种底色，标题区与操作区不另铺色。
 *
 * 取 `surface` 而不是 `surface-elevated`：表单控件填的是 elevated，卡片也用它的话，
 * 暗色下输入框只剩一圈描边、看不出哪里能填。描边负责把卡片从遮罩后的界面里分出来。
 */
export const MODAL_SURFACE_CLASS = "rounded-modal border border-line bg-surface shadow-2xl";

/**
 * 卡片高度封顶在遮罩的可用高度内：内容再长也只让中间的 [`MODAL_BODY_CLASS`] 滚动，标题与
 * 操作区始终看得见——否则小窗口里"完成 / 取消"被推到屏幕外，弹窗关不掉。
 */
export const MODAL_CARD_CLASS = `mx-4 flex max-h-full w-full flex-col p-6 ${MODAL_SURFACE_CLASS}`;

/** 负边距 + 等量内边距：滚动条贴着卡片边缘，控件的聚焦描边也不会被滚动区裁掉。 */
export const MODAL_BODY_CLASS = "-mx-6 -my-1 min-h-0 flex-1 overflow-y-auto px-6 py-1";

export const MODAL_TITLE_CLASS = "mb-4 shrink-0 text-body font-semibold text-fg";

export const MODAL_FOOTER_CLASS = "mt-5 flex shrink-0 flex-wrap justify-end gap-2";
