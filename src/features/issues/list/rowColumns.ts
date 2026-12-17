/**
 * 统一列表「类型」「负责」两列与每行一句提示的取值（Q175 D1b 返工，设计稿 v3 第二节）。
 * 纯函数，只读 `IssueRecord` / `IntakeItem` 已有字段；翻译与对话名由组件做。
 */
import type { IssueStatus, IssueType } from "../../../generated/commands";
import { declinedBackDetail, taskStatusView } from "../colleague/assignerStatus";
import { ISSUE_STATUS_KEY_PREFIX } from "../colleague/inProgress";
import { colleagueInfoOf, isColleagueAssignee } from "../colleague/kindGuards";
import { issueStatusHintKey } from "../colleague/statusHint";
import { QUESTION_ROW_GLYPH_STATUS } from "../questions/constants";
import { AUTO_ACCEPTED_KEY } from "./autoAcceptedConstants";
import { ISSUE_TYPE_OPTIONS } from "./columnConstants";
import { ISSUE_LIST_I18N_PREFIX, SELF_ASSIGNEE } from "./constants";
import { DECLINED_BACK_KEY } from "./declinedBackConstants";
import { isAutoAcceptedRow, type IssueListRow, type IssueListStatusRow } from "./groupRows";
import { sourceTagOf } from "./issueFilter";
import { OFFER_ROW_HINT_KEY } from "./offerConstants";

/** 一行的类型（宿主 `type` 字段）；没选、老数据为 null，界面显示「—」。不按来源推导。 */
export function issueTypeOf(row: IssueListRow): IssueType | null {
  if (row.kind === "issue") return row.issue.type ?? null;
  if (row.kind === "intake") return row.item.type ?? null;
  // 派任务不带类型。
  if (row.kind === "offer") return null;
  return row.issue?.type ?? null;
}

/** 状态列的图标：任务用自己的状态，问题行同「等你回答」。 */
export function rowGlyphStatus(row: IssueListStatusRow): IssueStatus {
  return row.kind === "issue" ? row.issue.status : QUESTION_ROW_GLYPH_STATUS;
}

/**
 * 状态列的图标与文案：同事派给我、本机已开始做时是「处理中」（Q272③a）；我派给同事的按派任务状态
 *（待接受 / 已接受）；被拒绝退回的写「待处理」（用户 11-19 定：红色「被拒绝」已经标在来源标签上，
 * 图标不变；详情标题旁同一口径，都由 `taskStatusView` 给）；其余同 {@link rowGlyphStatus}。
 */
export function rowStatusView(row: IssueListStatusRow): {
  glyph: IssueStatus;
  labelKey: string;
} {
  if (row.kind === "issue") return taskStatusView(row.issue);
  const glyph = rowGlyphStatus(row);
  return { glyph, labelKey: `${ISSUE_STATUS_KEY_PREFIX}${glyph}` };
}

/** 类型下拉的值 → 类型；认不出的（含「不选」的空串）为 null。 */
export function issueTypeFromValue(value: string): IssueType | null {
  return ISSUE_TYPE_OPTIONS.find((option) => option === value) ?? null;
}

/** 「负责」列显示什么：自己 / 同事（名字）/ 某个对话 / 新开对话 / 没指派 / 按来源兜底。 */
export type RowAssignee =
  | { kind: "self" }
  | { kind: "colleague"; name: string }
  | { kind: "thread"; threadId: string }
  | { kind: "newThread" }
  | { kind: "none" }
  | { kind: "label"; key: string };

const A = `${ISSUE_LIST_I18N_PREFIX}.assignee`;

export function rowAssigneeOf(row: IssueListRow): RowAssignee {
  if (row.kind === "issue") {
    const { issue } = row;
    if (issue.assigneeKind === SELF_ASSIGNEE) return { kind: "self" };
    // 同事负责（Q175-D6）：写同事的名字；宿主没带出名字时写「同事」。
    if (isColleagueAssignee(issue)) {
      const name = colleagueInfoOf(issue)?.assigneeDisplay?.trim() ?? "";
      return name ? { kind: "colleague", name } : { kind: "label", key: `${A}.colleague` };
    }
    if (issue.assigneeThreadId) return { kind: "thread", threadId: issue.assigneeThreadId };
    // 负责人是 Agent 却没有对话（宿主不该出现）：按来源兜底，认不出来源就写「Agent」。
    const tag = sourceTagOf(issue.source);
    return { kind: "label", key: tag ? `${ISSUE_LIST_I18N_PREFIX}.source.${tag}` : `${A}.agent` };
  }
  // 问题行：谁在等回答就写谁（提问的对话）。
  if (row.kind === "question") return { kind: "thread", threadId: row.threadId };
  // 还没接受，和待接入一样算没有负责人（筛选「负责人」同一口径）。
  if (row.kind === "offer") return { kind: "none" };
  // 待接入还没有负责人；Agent 来源带着建议的负责人。
  const suggestion = row.item.agent;
  if (!suggestion) return { kind: "none" };
  if (suggestion.assignee === SELF_ASSIGNEE) return { kind: "self" };
  if (suggestion.assignee === "existingThread" && suggestion.assigneeThreadId) {
    return { kind: "thread", threadId: suggestion.assigneeThreadId };
  }
  return { kind: "newThread" };
}

/** 每行一句提示：原文（问题、越档说明、研判范围）或一个 i18n key（要嵌原文时带插值 `values`）。 */
export type RowHint = { text: string } | { key: string; values?: Readonly<Record<string, string>> };

export function rowHintOf(row: IssueListRow): RowHint | null {
  if (row.kind === "issue") {
    const { issue } = row;
    if (issue.status === "awaiting_answer" && issue.question) return { text: issue.question };
    if (issue.escalationTier && issue.escalationDetail) return { text: issue.escalationDetail };
    if (issue.status === "ended" && issue.outcome) {
      return { key: `issues.outcome.${issue.outcome}` };
    }
    // 被拒绝退回的：对方写了原因就写「拒绝原因：」加原文，没写按下面的状态说明
    //（回到你手上，可以改派……）。
    const reason = declinedBackDetail(issue)?.reason;
    if (reason) return { key: DECLINED_BACK_KEY.reason, values: { reason } };
    // 同事派给我的跟着派任务状态说（与状态列、详情标题下同一口径），其余按宿主状态。
    return { key: issueStatusHintKey(issue) };
  }
  if (row.kind === "question") {
    const { question } = row.item;
    return { text: question.title || question.body };
  }
  if (row.kind === "offer") return { key: OFFER_ROW_HINT_KEY };
  // 已自动接收的单：说清是规则接的、任务已经建好，不用再点接受。
  if (isAutoAcceptedRow(row)) return { key: AUTO_ACCEPTED_KEY.hint };
  const { item } = row;
  if (item.state !== "pending") return null;
  if (item.agent) return item.agent.description ? { text: item.agent.description } : null;
  if (item.judgeState !== "done") return { key: `issues.intake.judge.${item.judgeState}` };
  if (item.suggestedScope) return { text: item.suggestedScope };
  return { key: `issues.intake.suggestion.${item.suggestion}` };
}
