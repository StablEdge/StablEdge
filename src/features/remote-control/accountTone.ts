/**
 * 信号板配色（unslop 稿 11-07，Q394）：平时一排灰，只有断开的那一格亮。
 *
 * - 红（danger）只给断开的卡：状态标签、修复行文字、连接点。
 * - 实心蓝只给页头「添加渠道」和断开卡上那一个修复按钮；其余按钮一律次按钮。
 * - 渠道图标角上的连接点：实心 = 连通，空心 = 没配完 / 连接中，红 = 断开，淡 = 停用。
 */
import {
  ACTION_BTN_CLASS,
  ACTION_BTN_PRIMARY_CLASS,
} from "../../components/Skills/catalogCardStyles";
import type { StatusTagTone } from "../../shared/ui/StatusTag";
import type { AccountHealth, AccountTag } from "./accountHealth";

/** 连接点的五种样子；`live` 只给页头「接收中」。 */
export type ConnectionDotState = "solid" | "hollow" | "broken" | "off" | "live";

/** 算「断开」的标签：缺凭据 / 要重新授权、登录失效、连不上。 */
const BROKEN_TAGS: ReadonlySet<AccountTag> = new Set(["attention", "expired", "unreachable"]);

export function isBrokenHealth(health: Pick<AccountHealth, "tag">): boolean {
  return health.tag !== null && BROKEN_TAGS.has(health.tag);
}

/** 卡片图标角上的连接点；总开关关着（已暂停）或还不知道状态时不画。 */
export function connectionDotState(health: Pick<AccountHealth, "tag">): ConnectionDotState | null {
  switch (health.tag) {
    case "attention":
    case "expired":
    case "unreachable":
      return "broken";
    case "setup":
    case "connecting":
      return "hollow";
    case "ok":
    case "sendOnly":
      return "solid";
    case "disabled":
      return "off";
    default:
      return null;
  }
}

/** 卡片右上状态标签的配色：断开红，停用 / 暂停淡灰，其余（含未配完、连接中）都是普通灰。 */
export function cardTagTone(tag: AccountTag): StatusTagTone {
  if (BROKEN_TAGS.has(tag)) return "bad";
  if (tag === "disabled" || tag === "paused") return "off";
  return "ok";
}

/** 卡片 footer 按钮的档位：只有「修好一处断开」才是主色，别的入口都是次按钮。 */
export function cardActionClass(repairsBreak: boolean): string {
  return repairsBreak ? ACTION_BTN_PRIMARY_CLASS : ACTION_BTN_CLASS;
}

/** 渠道卡修复按钮：只有断开时用主色，其余（未配完、待放行、启用、连接中重试）都是次按钮。 */
export function fixButtonClass(health: Pick<AccountHealth, "tag">): string {
  return cardActionClass(isBrokenHealth(health));
}

/** 修复行文字：断开红，待放行次一级文字色，其余安静的 subtle。 */
export function fixTextClass(health: Pick<AccountHealth, "tag" | "action">): string {
  if (isBrokenHealth(health)) return "text-danger";
  if (health.action === "approve") return "text-fg-secondary";
  return "text-fg-subtle";
}
