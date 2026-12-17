/**
 * 连接点的样式（unslop 稿 11-07 的签名细节）：一颗 8 见方的小圆点，静止不动。
 * 渠道图标角上、侧栏「远端控制」的红点、页头「接收中」的蓝点共用这一份。
 */
import type { ConnectionDotState } from "./accountTone";

const DOT_BASE_CLASS = "inline-block h-2 w-2 shrink-0 rounded-full";

/** 各状态的填充：实心灰、空心灰（描边）、红、淡灰、蓝。 */
export const CONNECTION_DOT_STATE_CLASS: Readonly<Record<ConnectionDotState, string>> = {
  solid: "bg-fg-muted",
  hollow: "border border-fg-muted bg-surface-elevated",
  broken: "bg-danger",
  off: "bg-fg-subtle",
  live: "bg-brand",
};

/** 叠在图标块上时的位置和外圈（外圈 = 卡片底色，像从图标上抠出来）。 */
const DOT_OVERLAY_CLASS = "absolute -bottom-0.5 -right-0.5 ring-2 ring-surface-elevated";

export function connectionDotClass(state: ConnectionDotState, overlay = false): string {
  return `${DOT_BASE_CLASS} ${CONNECTION_DOT_STATE_CLASS[state]}${overlay ? ` ${DOT_OVERLAY_CLASS}` : ""}`;
}
