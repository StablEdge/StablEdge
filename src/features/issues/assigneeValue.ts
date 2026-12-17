/** 负责人 / 验收人选择的值与校验（新建任务、接入 Agent 待办共用）。 */
import type { ReviewerKind } from "../../generated/commands";
import { PICKED_ASSIGNEE_KIND, type PickedAssigneeKind } from "./colleague/constants";
import type { AssigneeChoice } from "./constants";

/** 选中的同事（Q175-D6）：UB 用户 id 与显示名。 */
export interface ColleaguePick {
  userUuid: string;
  display: string;
  /** 本地过滤用的真名、昵称、用户名（Q-315）；只在从同事目录来的候选上有。 */
  searchNames?: readonly string[];
}

/** 负责人与验收人的选择；对话 id 为空串表示还没选。 */
export interface AssigneeValue {
  assignee: AssigneeChoice;
  assigneeThread: string;
  reviewer: ReviewerKind;
  reviewerThread: string;
  /**
   * 选了同事时有值（只在同事开关打开时出现）。此时 `assignee` 保持 `self`：任务先建在自己名下，
   * 再派给同事；派不出去时就留在自己名下。
   */
  colleague?: ColleaguePick | null;
  /**
   * 负责人面板选「新对话」时带出：新对话放进的工作区（null = 不归入工作区）与模型（null = 窗口
   * 默认模型）。不给（undefined）表示没在面板里选过，调用方沿用各自原来的口径。
   */
  workspaceUuid?: string | null;
  modelKey?: string | null;
}

/** 还缺哪个必选的对话：选了「已有对话」或「Agent 验收」却没选对话时不能提交。 */
export function assigneeIncomplete(value: AssigneeValue): boolean {
  return (
    (value.assignee === "existingThread" && !value.assigneeThread) ||
    (value.reviewer === "agent" && !value.reviewerThread)
  );
}

/** 选中的负责人是自己、我的 Agent 还是同事。 */
export function pickedAssigneeKind(value: AssigneeValue): PickedAssigneeKind {
  if (value.colleague) return PICKED_ASSIGNEE_KIND.colleague;
  return value.assignee === PICKED_ASSIGNEE_KIND.self
    ? PICKED_ASSIGNEE_KIND.self
    : PICKED_ASSIGNEE_KIND.agent;
}

/** 选中同事：负责人回到自己（先建在自己名下），验收人固定为本人（宿主也会强制）。 */
export function applyColleaguePick(value: AssigneeValue, colleague: ColleaguePick): AssigneeValue {
  return {
    ...value,
    assignee: "self",
    assigneeThread: "",
    reviewer: "human",
    reviewerThread: "",
    colleague,
  };
}
