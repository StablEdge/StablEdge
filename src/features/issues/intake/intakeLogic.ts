/** 待接入页与准入设置的纯逻辑：档位选项、名单文本、链接、可执行的操作。不碰 store 与 IPC。 */
import type {
  AgentIntakeSuggestion,
  IntakeAcceptInput,
  IntakeItem,
  Tier,
} from "../../../generated/commands";
import type { SettingsTab } from "../../settings/navigation";
import type { AssigneeValue } from "../assigneeValue";
import { NEVER_OFFERED_TIERS } from "../constants";
import { platformSpecOf, sourceI18nId } from "../platformSource";
import {
  COLLEAGUE_SOURCE,
  EXTERNAL_LINK_PREFIX,
  INTAKE_ACTOR_FALLBACK_COLLEAGUE_KEY,
  INTAKE_ACTOR_FALLBACK_EXTERNAL_KEY,
  INTAKE_JUDGE_CREDENTIALS,
  INTAKE_JUDGE_CREDENTIALS_KEY,
  INTAKE_JUDGE_FAILED_KEY,
  INTAKE_JUDGE_NO_MODEL,
  INTAKE_JUDGE_NO_MODEL_KEY,
  INTAKE_JUDGE_SETTINGS_TAB,
  INTAKE_JUDGE_UPSTREAM,
  INTAKE_JUDGE_UPSTREAM_KEY,
  INTAKE_SOURCE_KEY_PREFIX,
  LIST_LINE_SEPARATOR,
  MENTION_PLACEHOLDER_PATTERN,
  READABLE_ACTOR_SOURCES,
  TIER_ORDER,
} from "./constants";

/** 只用到的那一种调用形态；`TFunction<"pages">` 可以直接传进来。 */
export type IntakeTranslate = (key: string, options?: Record<string, string>) => string;

/** 发起人显示只用到的字段。 */
export type IntakeActorFields = Pick<IntakeItem, "source" | "actor" | "actorDisplay">;

/** 研判失败提示只用到的字段。 */
export type IntakeJudgeFields = Pick<IntakeItem, "state" | "judgeState" | "judgeErrorCode">;

/** 研判失败时界面的提示：文案 key、能否「重新研判」、需要时给出去设置页的入口。 */
export interface IntakeJudgeFailure {
  messageKey: string;
  canRetry: boolean;
  settingsLink?: SettingsTab;
}

/**
 * 研判失败的提示；没有失败时返回 `null`。没有模型 →「未配置可用模型」+ 去模型设置；
 * 凭据租约失败 →「登录状态失效」；连不上模型服务 →「连不上模型服务」；其他沿用原文案。只有待处理的记录能重新研判。
 */
export function intakeJudgeFailure(item: IntakeJudgeFields): IntakeJudgeFailure | null {
  if (item.judgeState !== "failed") return null;
  const canRetry = item.state === "pending";
  if (item.judgeErrorCode === INTAKE_JUDGE_NO_MODEL) {
    return {
      messageKey: INTAKE_JUDGE_NO_MODEL_KEY,
      canRetry,
      settingsLink: INTAKE_JUDGE_SETTINGS_TAB,
    };
  }
  if (item.judgeErrorCode === INTAKE_JUDGE_CREDENTIALS) {
    return { messageKey: INTAKE_JUDGE_CREDENTIALS_KEY, canRetry };
  }
  if (item.judgeErrorCode === INTAKE_JUDGE_UPSTREAM) {
    return { messageKey: INTAKE_JUDGE_UPSTREAM_KEY, canRetry };
  }
  return { messageKey: INTAKE_JUDGE_FAILED_KEY, canRetry };
}

/** 接入时可选的档位：不超过 `cap`，且永不提供的档位（改生产）剔掉。 */
export function tiersUpTo(cap: Tier): Tier[] {
  const limit = TIER_ORDER.indexOf(cap);
  return TIER_ORDER.filter((tier, index) => index <= limit && !NEVER_OFFERED_TIERS.includes(tier));
}

/** 文本区 → 名单：一行一条，去空白、去空行、去重（顺序保留）。 */
export function parseList(text: string): string[] {
  const seen = new Set<string>();
  for (const line of text.split(LIST_LINE_SEPARATOR)) {
    const entry = line.trim();
    if (entry) seen.add(entry);
  }
  return [...seen];
}

export function formatList(items: readonly string[]): string {
  return items.join(LIST_LINE_SEPARATOR);
}

/** 只有网页地址才给「打开来源」按钮。 */
export function isWebLink(link: string): boolean {
  return link.startsWith(EXTERNAL_LINK_PREFIX);
}

/**
 * 列表里显示的标题：外部标题 → 建议标题 → 正文开头交给样式截断。回退到正文时，IM 消息来源
 *（规格表 `caps.channelIntake`）原文里的 `@_user_1` 这类占位符剥掉（研判失败时才会走到这里）；
 * 剥完是空的就留原文。
 */
export function intakeHeadline(item: IntakeItem): string {
  if (item.title || item.suggestedTitle) return item.title || item.suggestedTitle || "";
  if (platformSpecOf(item.source)?.caps.channelIntake !== true) return item.text;
  return item.text.replace(MENTION_PLACEHOLDER_PATTERN, "").trim() || item.text;
}

/**
 * 「发起人」只能用它显示：有显示名用显示名；GitHub 的 actor 是 login，本身可读；同事来源显示
 * 「同事」；其余来源显示「{来源}用户」。永远不返回 uuid / open_id 这类裸 id。
 */
export function intakeActorLabel(item: IntakeActorFields, t: IntakeTranslate): string {
  const display = item.actorDisplay?.trim();
  if (display) return display;
  const actor = item.actor.trim();
  if (actor && READABLE_ACTOR_SOURCES.includes(item.source)) return actor;
  if (item.source === COLLEAGUE_SOURCE) return t(INTAKE_ACTOR_FALLBACK_COLLEAGUE_KEY);
  const source = t(`${INTAKE_SOURCE_KEY_PREFIX}${sourceI18nId(item.source)}`);
  return t(INTAKE_ACTOR_FALLBACK_EXTERNAL_KEY, { source });
}

/** 附言只用到的字段。 */
export type IntakeNoteFields = Pick<IntakeItem, "id" | "note">;

/** 发起人的附言（去首尾空白）；没有附言时返回 `null`，界面不渲染附言区块。 */
export function intakeNote(item: IntakeNoteFields): string | null {
  return item.note?.trim() || null;
}

/** Agent 待办接入表单的初始值：预填 Agent 的建议。 */
export function pickerFromSuggestion(agent: AgentIntakeSuggestion): AssigneeValue {
  return {
    assignee: agent.assignee,
    assigneeThread: agent.assigneeThreadId ?? "",
    reviewer: agent.reviewerKind,
    reviewerThread: agent.reviewerThreadId ?? "",
  };
}

/** 本人最终选的负责人 / 验收人 → 接入输入（总是显式传，宿主不再回落到建议）。 */
export function acceptPick(
  value: AssigneeValue,
): Pick<IntakeAcceptInput, "assignee" | "assigneeThreadId" | "reviewerKind" | "reviewerThreadId"> {
  return {
    assignee: value.assignee,
    assigneeThreadId: value.assignee === "existingThread" ? value.assigneeThread : null,
    reviewerKind: value.reviewer,
    reviewerThreadId: value.reviewer === "agent" ? value.reviewerThread : null,
  };
}

export interface IntakeActions {
  decide: boolean;
  retryReply: boolean;
  receipts: boolean;
}

export function intakeActions(item: IntakeItem): IntakeActions {
  return {
    decide: item.state === "pending",
    retryReply: item.replyState === "failed" && Boolean(item.replyEffectId),
    receipts: Boolean(item.replyEffectId),
  };
}
