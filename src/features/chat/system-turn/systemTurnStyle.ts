/**
 * 各来源系统轮的图标、配色与标签 key：原位提示条与吸顶精简条共用一份。
 * 现有四种（来信 Bot 绿、子代理 Inbox 蓝、插件继续 Play 蓝、兜底 Info 灰）不动；定时与
 * 「问题已回答」用 lucide 同套图标、info 蓝，和子代理、插件同属「系统送达」一家。
 */
import {
  AlarmClock,
  Bot,
  CalendarClock,
  Inbox,
  Info,
  MessageSquareReply,
  Play,
  SquareTerminal,
  Workflow,
  type LucideIcon,
} from "../../../shared/ui/icons";
import type { NoticeTone } from "../../../shared/ui/NoticeStrip";
import {
  CICD_WAKE_ENTRY_NAME,
  SLEEP_WAKE_ENTRY_NAME,
  TERMINAL_WAKE_ENTRY_NAME,
} from "../question-nav/questionSource";
import { SYSTEM_TURN_SOURCE, type SystemTurnSource } from "./systemTurn";

export interface SystemTurnStyle {
  icon: LucideIcon;
  iconClassName: string;
  tone: NoticeTone;
}

const INFO_ICON_CLASS = "text-info";

export const SYSTEM_TURN_STYLE: Record<SystemTurnSource, SystemTurnStyle> = {
  [SYSTEM_TURN_SOURCE.PEER]: { icon: Bot, iconClassName: "text-chat-peer", tone: "peer" },
  [SYSTEM_TURN_SOURCE.SUBAGENT]: { icon: Inbox, iconClassName: INFO_ICON_CLASS, tone: "info" },
  [SYSTEM_TURN_SOURCE.PLUGIN]: { icon: Play, iconClassName: INFO_ICON_CLASS, tone: "info" },
  [SYSTEM_TURN_SOURCE.QUESTION]: {
    icon: MessageSquareReply,
    iconClassName: INFO_ICON_CLASS,
    tone: "info",
  },
  [SYSTEM_TURN_SOURCE.SCHEDULE]: {
    icon: CalendarClock,
    iconClassName: INFO_ICON_CLASS,
    tone: "info",
  },
  [SYSTEM_TURN_SOURCE.GENERIC]: { icon: Info, iconClassName: "text-fg-muted", tone: "info" },
};

/** 原位提示条行首的标签（chat 命名空间）。 */
export const SYSTEM_TURN_LABEL_KEY: Record<SystemTurnSource, string> = {
  [SYSTEM_TURN_SOURCE.PEER]: "peer.badge",
  [SYSTEM_TURN_SOURCE.SUBAGENT]: "systemTurn.subagent",
  [SYSTEM_TURN_SOURCE.PLUGIN]: "systemTurn.plugin",
  [SYSTEM_TURN_SOURCE.QUESTION]: "systemTurn.question",
  [SYSTEM_TURN_SOURCE.SCHEDULE]: "systemTurn.schedule",
  [SYSTEM_TURN_SOURCE.GENERIC]: "systemTurn.label",
};

/** 吸顶精简条的标签：名词短语，来信、子代理与原位叫法不同，其余沿用原位标签。 */
export const SYSTEM_PIN_LABEL_KEY: Record<SystemTurnSource, string> = {
  ...SYSTEM_TURN_LABEL_KEY,
  [SYSTEM_TURN_SOURCE.PEER]: "systemTurn.pin.peer",
  [SYSTEM_TURN_SOURCE.SUBAGENT]: "systemTurn.pin.subagent",
};

/** 后台任务（不是子代理）送达时的种类。 */
export const BACKGROUND_KIND = {
  TERMINAL: "terminal",
  CI: "ci",
  SLEEP: "sleep",
} as const;
export type BackgroundKind = (typeof BACKGROUND_KIND)[keyof typeof BACKGROUND_KIND];

/** 送达正文段名 → 后台任务种类；子代理返回 null。 */
export function backgroundKindOf(entryName: string): BackgroundKind | null {
  if (entryName === TERMINAL_WAKE_ENTRY_NAME) return BACKGROUND_KIND.TERMINAL;
  if (entryName === CICD_WAKE_ENTRY_NAME) return BACKGROUND_KIND.CI;
  if (entryName === SLEEP_WAKE_ENTRY_NAME) return BACKGROUND_KIND.SLEEP;
  return null;
}

/** 后台条（BackgroundSubagentBar）已在用的图标，按种类取。 */
export const BACKGROUND_ICON: Record<BackgroundKind, LucideIcon> = {
  [BACKGROUND_KIND.TERMINAL]: SquareTerminal,
  [BACKGROUND_KIND.CI]: Workflow,
  [BACKGROUND_KIND.SLEEP]: AlarmClock,
};
