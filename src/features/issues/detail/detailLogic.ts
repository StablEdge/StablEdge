/** 任务详情（详情稿 v13）的纯逻辑：来源、交付说明、打回原因、历史里的「谁」。 */
import type { IssueDetail, IssueHistoryEntry, IssueRecord } from "../../../generated/commands";
import { colleagueInfoOf, isAssignedToMe } from "../colleague/kindGuards";
import { COLLEAGUE_TASK_STATUS } from "../colleague/taskActionConstants";
import {
  DELIVERED_STATUSES,
  DETAIL_KEY,
  HISTORY_ACTOR,
  HISTORY_KIND_SUBMITTED,
} from "./detailConstants";

/** 标题旁「谁派发的」：同事派来的写派发人；自己建的写「自建」；待接入接进来的不写（来源在「关联」里）。 */
export type DetailOrigin = { kind: "assigned"; name: string } | { kind: "own" } | null;

export function detailOrigin(issue: IssueRecord): DetailOrigin {
  const info = colleagueInfoOf(issue);
  if (info && isAssignedToMe(issue)) return { kind: "assigned", name: info.assigneeDisplay || "" };
  return issue.intakeId === null ? { kind: "own" } : null;
}

export interface DetailNote {
  text: string;
  /** 写下的时间（毫秒）；不知道时为 null。 */
  at: number | null;
}

/**
 * 交付说明。同事任务已交回时是交回说明（我交的，或对方交给我的）；否则取 Agent 最近一次交付
 * （宿主 `submitted` 历史的正文），只在交付之后的状态显示，越档待批时不算交付。
 */
export function deliveryNote(detail: IssueDetail): DetailNote | null {
  const { issue, history } = detail;
  const info = colleagueInfoOf(issue);
  if (info?.status === COLLEAGUE_TASK_STATUS.submitted && info.submittedSummary) {
    return { text: info.submittedSummary, at: info.statusAt > 0 ? info.statusAt : null };
  }
  if (issue.escalationTier || !DELIVERED_STATUSES.includes(issue.status)) return null;
  let latest: IssueHistoryEntry | null = null;
  for (const entry of history) {
    if (entry.kind !== HISTORY_KIND_SUBMITTED || !entry.text.trim()) continue;
    if (!latest || entry.at > latest.at) latest = entry;
  }
  return latest ? { text: latest.text, at: latest.at } : null;
}

/** 对方打回的原因：同事派给我、派任务状态是「被打回」时才有。 */
export function returnReason(issue: IssueRecord): string | null {
  const info = colleagueInfoOf(issue);
  if (!info || !isAssignedToMe(issue)) return null;
  if (info.status !== COLLEAGUE_TASK_STATUS.returned) return null;
  return info.reason || null;
}

/** 历史条目里的「谁」：给文案 key 或直接给名字；宿主、外部平台和认不出的同事不写。 */
export type HistoryActor = { key: string } | { name: string } | null;

export function historyActor(actor: string, issue: IssueRecord | undefined): HistoryActor {
  if (actor === HISTORY_ACTOR.self) return { key: DETAIL_KEY.actorSelf };
  if (actor.startsWith(HISTORY_ACTOR.agentPrefix)) return { key: DETAIL_KEY.actorAgent };
  if (!actor.startsWith(HISTORY_ACTOR.colleaguePrefix) || !issue) return null;
  const info = colleagueInfoOf(issue);
  const userUuid = actor.slice(HISTORY_ACTOR.colleaguePrefix.length);
  const name = info && info.assigneeUserUuid === userUuid ? info.assigneeDisplay || "" : "";
  return name ? { name } : null;
}
