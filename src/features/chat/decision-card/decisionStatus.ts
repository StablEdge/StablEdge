import type { LucideIcon } from "../../../shared/ui/icons";
import {
  Ban,
  CheckCircle2,
  CirclePause,
  Clock,
  Play,
  Save,
  Send,
  ShieldX,
  TimerOff,
  Trash2,
  XCircle,
} from "../../../shared/ui/icons";
import type { StatusTagTone } from "../../../shared/ui/statusDot";

/**
 * 「待你确认」卡的统一状态表：状态词、色调、结局图标只在这里定一份。
 * 卡片、待确定面板的镜像行、输入框上方的提示条都读这张表，不再各写一套映射。
 *
 * 用户 11-17 定：等待中一律叫「待确认」（提问卡也是）；结束后按结局分别说
 * 「已回答 / 已允许 / 已保存 / 已拒绝 / 已过期 …」。
 */
export const DECISION_STATUSES = [
  "waiting",
  "approved",
  "saved",
  "deleted",
  "answered",
  "forwarded",
  "rejected",
  "expired",
  "cancelled",
  "interrupted",
  "failed",
  "resumed",
] as const;

export type DecisionStatus = (typeof DECISION_STATUSES)[number];

export type DecisionStatusMeta = {
  /** chat 命名空间下的状态词。 */
  labelKey: string;
  tone: StatusTagTone;
  /** 结局行开头的图标；等待中不画结局行，图标只给导航条用。 */
  icon: LucideIcon;
};

const KEY_PREFIX = "decision.status.";

export const DECISION_STATUS_META: Readonly<Record<DecisionStatus, DecisionStatusMeta>> = {
  waiting: { labelKey: `${KEY_PREFIX}waiting`, tone: "wait", icon: Clock },
  approved: { labelKey: `${KEY_PREFIX}approved`, tone: "ok", icon: CheckCircle2 },
  saved: { labelKey: `${KEY_PREFIX}saved`, tone: "ok", icon: Save },
  deleted: { labelKey: `${KEY_PREFIX}deleted`, tone: "ok", icon: Trash2 },
  answered: { labelKey: `${KEY_PREFIX}answered`, tone: "ok", icon: CheckCircle2 },
  forwarded: { labelKey: `${KEY_PREFIX}forwarded`, tone: "ok", icon: Send },
  rejected: { labelKey: `${KEY_PREFIX}rejected`, tone: "off", icon: ShieldX },
  expired: { labelKey: `${KEY_PREFIX}expired`, tone: "off", icon: TimerOff },
  cancelled: { labelKey: `${KEY_PREFIX}cancelled`, tone: "off", icon: Ban },
  interrupted: { labelKey: `${KEY_PREFIX}interrupted`, tone: "off", icon: CirclePause },
  // 第二批借外壳的卡（S6）：模型失败、插件续跑。
  failed: { labelKey: `${KEY_PREFIX}failed`, tone: "bad", icon: XCircle },
  resumed: { labelKey: `${KEY_PREFIX}resumed`, tone: "ok", icon: Play },
};

export function isDecisionStatus(value: unknown): value is DecisionStatus {
  return typeof value === "string" && (DECISION_STATUSES as readonly string[]).includes(value);
}

/** 还在等用户的状态：只有这一种会倒计时、出操作区、进导航。 */
export function isDecisionWaiting(status: DecisionStatus): boolean {
  return status === "waiting";
}

/**
 * 旧消息段的状态字段五花八门（工具确认是 pending / approved / denied / expired，
 * 提问卡只有「有没有答案」），这里统一换算；认不出的按「已取消」兜底，
 * 宁可让历史卡显示成已结束，也不能让它重新出现可点的按钮。
 */
const LEGACY_STATUS: Readonly<Record<string, DecisionStatus>> = {
  pending: "waiting",
  waiting: "waiting",
  approved: "approved",
  allowed: "approved",
  granted: "approved",
  saved: "saved",
  deleted: "deleted",
  answered: "answered",
  forwarded: "forwarded",
  denied: "rejected",
  declined: "rejected",
  rejected: "rejected",
  expired: "expired",
  timeout: "expired",
  cancelled: "cancelled",
  canceled: "cancelled",
  interrupted: "interrupted",
  failed: "failed",
  resumed: "resumed",
};

export function toDecisionStatus(raw: string | null | undefined): DecisionStatus {
  if (!raw) return "cancelled";
  return LEGACY_STATUS[raw] ?? "cancelled";
}
