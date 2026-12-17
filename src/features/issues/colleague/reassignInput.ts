/**
 * 行内负责人插槽选出的值 → `issue_reassign` 入参（Q175-D6）。改回自己、改给 Agent 始终可用；
 * 派给同事走单独的入口（`colleagueReassignInput`），只有开关开着时才会被调用。
 */
import type { IssueRecord } from "../../../generated/commands";
import type { IssueReassignArgsInput } from "../../../platform/issueCommands";
import { PICKER_GROUPS, type PickerGroupKey } from "../assignee/constants";
import { toDueWire } from "../assignee/dueWire";
import type { AssigneeValue } from "../assigneeValue";
import { COLLEAGUE_ROLE } from "./constants";
import { colleagueInfoOf } from "./kindGuards";

export function reassignInputOf(value: AssigneeValue): IssueReassignArgsInput {
  if (value.assignee === "self") return { kind: "self" };
  const agentReviewer = value.reviewer === "agent" && value.reviewerThread;
  return {
    kind: "agent",
    // 选「新开对话」时不给对话 id，由宿主新开一条。
    assigneeThreadId: value.assignee === "existingThread" ? value.assigneeThread || null : null,
    reviewerKind: value.reviewer,
    reviewerThreadId: agentReviewer ? value.reviewerThread : null,
    ...newThreadPlacement(value),
  };
}

/**
 * 新对话的工作区与模型：只在负责人面板里选过（不是 undefined）时才带，没选过的调用方入参与原来一样；
 * 已有对话一律不带（宿主对已有对话带模型会拒绝）。
 */
function newThreadPlacement(value: AssigneeValue): Partial<IssueReassignArgsInput> {
  if (value.assignee !== "newThread") return {};
  return {
    ...(value.workspaceUuid !== undefined ? { workspaceUuid: value.workspaceUuid } : {}),
    ...(value.modelKey !== undefined ? { modelKey: value.modelKey } : {}),
  };
}

export interface ColleagueReassignChoice {
  userUuid: string;
  display: string;
  /** `dueWire.ts` 换好的 ISO 8601；没有截止为 null。 */
  dueWire: string | null;
  note: string | null;
}

export function colleagueReassignInput(choice: ColleagueReassignChoice): IssueReassignArgsInput {
  return {
    kind: "colleague",
    colleagueUserUuid: choice.userUuid,
    colleagueDisplay: choice.display,
    dueWire: choice.dueWire,
    note: choice.note,
  };
}

/**
 * 行内改负责人：选了同事（只有开关开着时弹出层才给同事组）走派任务，截止取任务自己的，
 * 经 `dueWire.ts` 换成带偏移 ISO；其余同 {@link reassignInputOf}。
 */
export function rowReassignInput(
  issue: Pick<IssueRecord, "dueAt">,
  value: AssigneeValue,
): IssueReassignArgsInput {
  if (!value.colleague) return reassignInputOf(value);
  return colleagueReassignInput({
    userUuid: value.colleague.userUuid,
    display: value.colleague.display,
    dueWire: toDueWire(issue.dueAt),
    note: null,
  });
}

/** 接收方（别人派给我的任务）不能再转派给第三人：行内弹出层不给「同事」组。 */
export function rowAssigneeGroups(issue: IssueRecord): readonly PickerGroupKey[] {
  return colleagueInfoOf(issue)?.role === COLLEAGUE_ROLE.assignee
    ? PICKER_GROUPS.filter((group) => group !== "colleague")
    : PICKER_GROUPS;
}
