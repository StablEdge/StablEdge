/**
 * 助手回复底部元信息行（时间、耗时、模型名）在窄栏里的收起顺序（U-08）。
 *
 * 行本身是 `@container`，按行宽而不是窗口宽判断：终端面板、分栏把对话区挤窄时
 * 窗口仍然很宽。优先级从低到高依次收起：日期 → 时刻；耗时和模型名始终保留，
 * 模型名最后靠截断让位，完整时间放在时间段的悬停提示里。
 * Tailwind 只认源码里的完整类名，断点必须写成字面量，不能拼接。
 */

/** 元信息行容器：开启容器查询。 */
export const TURN_META_CONTAINER_CLASS = "@container mt-2";

/** 完整「日期 + 时刻」：行宽不小于 24rem 时显示。 */
export const TURN_META_FULL_STAMP_CLASS = "hidden @[24rem]:inline";

/** 只显示时刻：行宽在 18rem～24rem 之间时替代完整时间。 */
export const TURN_META_CLOCK_STAMP_CLASS = "hidden @[18rem]:inline @[24rem]:hidden";

/** 没有耗时可显示时，时刻是唯一的时间信息，窄于 18rem 也不收起。 */
export const TURN_META_CLOCK_ONLY_CLASS = "inline @[24rem]:hidden";

/** 耗时紧跟在时间后面；时间整段收起（窄于 18rem）时去掉左边距。 */
export const TURN_META_DURATION_CLASS = "@[18rem]:ml-1.5 text-fg-subtle";

/** 只含时刻的格式：时分秒，12/24 小时制由 locale 决定。 */
export const TURN_META_CLOCK_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
};
