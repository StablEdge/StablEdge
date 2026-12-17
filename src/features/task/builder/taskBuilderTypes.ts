import type { TaskGraphOperationEvent } from "./graphOpApplier";
import type { ToolPermissionApprovalScope, UserQuestionSpec } from "../../../entities/chat/types";

export type TaskBuilderPanelMode = "docked" | "floating";
export type TaskBuilderShellPolicy = "auto" | "once" | "always";

export interface TaskBuilderQuestion {
  questionId: string;
  question: string;
  options: Array<{ label: string; description?: string }>;
  allowMultiple: boolean;
  questions?: UserQuestionSpec[];
}

export interface TaskBuilderApproval {
  approvalId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  kind?: string;
  timeoutSeconds?: number;
  /** 放行记账类别；决定"本轮都允许⟨类别⟩"的措辞。 */
  sessionKey?: string;
  /** 仅 sidecar 声明「这张卡归面板 shell 档位管」时才有；其它卡走通用按钮，不套面板档位。 */
  approvalMode?: TaskBuilderShellPolicy;
  /** 该类别能否被「本轮全部允许」买断；为假时不给总放行按钮。 */
  turnWideAllowed?: boolean;
  /** `single_call` 时只允许对当前调用做允许 / 拒绝。 */
  approvalScope?: ToolPermissionApprovalScope;
}

export type TaskGraphOperationHandler = (
  event: TaskGraphOperationEvent,
) => Promise<Record<string, unknown>>;
