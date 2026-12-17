/**
 * 对话区纵向间距：所有气泡（用户气泡、跨对话来信、子代理 / 后台终端送达、插话）和回复共用这一套，
 * 不在各组件里各写各的。数值走 Tailwind 间距刻度（读主题变量，见 shared/theme/tailwindScales）。
 *
 * 版式：相邻块之间隔一个 STACK_GAP；每一轮的首块上方再留一个 LEAD_INSET。轮首块吸顶时，
 * LEAD_INSET 就是吸顶块离滚动容器上沿的距离（画在吸顶底衬里）；不吸顶的轮次把它挂在轮次外层，
 * 所以不管首块是气泡、提示条还是占位条，也不管吸顶开关开没开，与上一轮的距离都一样。
 * 问题导航跳转、贴底跟随都以轮次顶边为准，LEAD_INSET 在轮次之内，落点与吸顶位置一致。
 */

/** 相邻块之间（轮与轮、轮内各 turn）。 */
export const CHAT_STACK_GAP_CLASS = "space-y-6";

/** 抵消后面那一个 STACK_GAP：给不占位的吸顶锚点（高 0）用，锚点不额外撑开间距。 */
export const CHAT_STACK_GAP_CANCEL_CLASS = "!-mb-6";

/** 轮首块上方的留白，见文件头。 */
export const CHAT_LEAD_INSET_CLASS = "pt-6";

/** 来源标签（插话、子代理插话、插件发起、问题表回答）与下方气泡之间。 */
export const CHAT_ORIGIN_LABEL_GAP_CLASS = "gap-1";
