/**
 * 接受 Agent 待办时选了同事（同事三线 ①「接受后补派出」）：接受的入参带不了同事，宿主按「自己」建好
 * 任务；这里再走新建任务选同事同一条路（`dispatchToColleague`）派出去。派不出去时任务留在自己名下，
 * 抛 {@link IntakeDispatchKept}，界面按派出失败的口径提示（不跳走，免得提示看不到）。
 */
import type { AgentIntakeSuggestion } from "../../../generated/commands";
import type { AssigneeValue } from "../assigneeValue";
import { DISPATCH_FAILED_I18N_KEY } from "../colleague/constants";
import { dispatchToColleague } from "../colleague/createDispatch";
import { dispatchErrorKey } from "../colleague/dispatchError";
import { issueErrorKey } from "../issueLogic";

/** 已接受、任务已建好，但没派给同事。 */
export class IntakeDispatchKept extends Error {
  readonly issueId: string;
  readonly reason: unknown;

  constructor(issueId: string, reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = "IntakeDispatchKept";
    this.issueId = issueId;
    this.reason = reason;
  }
}

/** 接受成功后：选了同事就先派出，成功（或没选同事）再跳到任务。 */
export async function dispatchAfterAccept(
  issueId: string | null,
  picked: AssigneeValue | null,
  agent: AgentIntakeSuggestion | null,
  onAccepted: (issueId: string) => void,
): Promise<void> {
  if (!issueId) return;
  const colleague = picked?.colleague;
  const error = colleague
    ? await dispatchToColleague(issueId, colleague, agent?.dueAt ?? null)
    : null;
  if (error !== null) throw new IntakeDispatchKept(issueId, error);
  onAccepted(issueId);
}

/** 待接受详情的错误文案键（pages 命名空间）：派出失败按同事口径，其余照任务错误。 */
export function intakeErrorKey(error: unknown): string {
  if (error instanceof IntakeDispatchKept) {
    return dispatchErrorKey(error.reason, DISPATCH_FAILED_I18N_KEY.reselect);
  }
  return issueErrorKey(error);
}
