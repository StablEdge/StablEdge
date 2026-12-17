/**
 * 「处理同事任务」确认卡：本人点了「确认」之后执行（同事三线接口 v1 §2.3）。只调待办页已有的
 * 函数和命令，不新增宿主接口：
 *
 * | 动作 | 执行 |
 * |---|---|
 * | accept，to_thread=this | `todoAccept.ts` 的 `acceptTodo`（与待办卡「接收」同一套） |
 * | accept，to_thread=new / self | 同样的命令，负责人换成新对话 / 本人 |
 * | decline | 同事派来的：`issue_colleague_task_action` decline；待接入：`issue_intake_reject` |
 * | approve / return | `review_via=colleague`：派发人「批准 / 退回」；`thread`：本人验收 `issue_review` |
 *
 * 验收留言（用户 11-19 定）：退回的原因随「退回」一起发；同事那一路「通过」没有文字字段，成功后用转发的
 * 回复发送函数（`shareGateway.reply`）把留言发到这条派任务。通过已成功、留言没发出时仍算执行成功，
 * 回执带 `message_failed: CODE`，见 `taskActionMessage.ts`。
 *
 * 外部来源接受时不放开执行封顶（`allowExec=false`），和待办卡直接接收一致；卡上「接受后执行方式」
 * 只读展示宿主现算的结果。
 */
import type { IntakeAcceptInput, IntakeItem, TaskAction } from "../../../generated/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { CommandError, invokeCmd } from "../../../platform/invoke";
import {
  TASK_ACTION,
  TASK_ACTION_MARKER,
  TASK_ACTION_TO_THREAD,
  TASK_REVIEW_VIA,
  type TaskActionSpec,
} from "../../../entities/chat/taskActionConfirmKind";
import { acceptTodo, TodoAcceptedWithoutIssueError } from "../../chat/example-prompts/todoAccept";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import type { TodoCandidate } from "../../chat/example-prompts/todoCandidates";
import type { AssigneeValue } from "../assigneeValue";
import type { AssigneeChoice } from "../constants";
import { ASSIGNER_ACTION, type AssignerAction } from "../colleague/assignerConstants";
import { usePendingOffersStore } from "../colleague/pendingOffersStore";
import { ASSIGNEE_ACTION } from "../colleague/taskActionConstants";
import { assignerText } from "../colleague/useAssignerTaskAction";
import { handoffPicker, intakeTierCap } from "../intake/handoffLogic";
import { acceptPick, pickerFromSuggestion, tiersUpTo } from "../intake/intakeLogic";
import { useIntakeStore } from "../intake/intakeStore";
import { useIssuesStore } from "../issuesStore";
import { doneReceipt } from "./taskActionCardModel";
import { failedReceipt, TaskActionError, TASK_ACTION_CODE } from "./taskActionErrors";
import { appendMessageReceipt, type SentMessage } from "./taskActionMessage";
import { resolvePendingTodo, reviewTarget, type ReviewTarget } from "./taskActionTargets";

const NEW_THREAD: AssigneeChoice = "newThread";
/** 外部来源接受时不放开执行封顶（Agent 不能替本人勾「允许执行」）。 */
const KEEP_EXEC_CAP = { allowExec: false } as const;

function scope() {
  return requireAccountScopeToken();
}

function colleagueAction(shareUuid: string, action: TaskAction, text: string | null) {
  return invokeCmd(CMD.ISSUE_COLLEAGUE_TASK_ACTION, {
    input: { shareUuid, action, text },
    scopeToken: scope(),
  });
}

/**
 * 待接入换负责人，取值口径同 `todoAccept.ts`：新对话沿用 Agent 建议的验收人（外部来源是本人、
 * 档位取封顶内最高一档）；交给本人就是待接入详情的默认值。
 */
function intakeInput(item: IntakeItem, toNew: boolean): IntakeAcceptInput {
  const base: AssigneeValue = item.agent ? pickerFromSuggestion(item.agent) : handoffPicker();
  const picked: AssigneeValue = toNew
    ? { ...base, assignee: NEW_THREAD, assigneeThread: "" }
    : handoffPicker();
  if (item.agent && toNew) return acceptPick(picked);
  const tiers = tiersUpTo(intakeTierCap(item, picked));
  return { ...acceptPick(picked), maxTier: tiers[tiers.length - 1] ?? item.capTier };
}

/** to_thread=new / self：命令与 `acceptTodo` 相同，只是负责人不同。 */
async function acceptElsewhere(todo: TodoCandidate, toNew: boolean): Promise<void> {
  const issues = useIssuesStore.getState();
  const target = toNew ? ({ kind: "agent" } as const) : ({ kind: "self" } as const);
  switch (todo.kind) {
    case "offer": {
      const result = await colleagueAction(todo.offer.shareUuid, ASSIGNEE_ACTION.accept, null);
      void usePendingOffersStore.getState().resolve(todo.offer.shareUuid);
      if (!result.issue) throw new TodoAcceptedWithoutIssueError();
      // 同事任务接受后本机待办默认在本人手上；交给新对话再改派一次。
      if (toNew) await issues.reassign(result.issue.id, target);
      return;
    }
    case "intake":
      await useIntakeStore.getState().accept(todo.item.id, intakeInput(todo.item, toNew));
      return;
    case "declined":
      return issues.reassign(todo.issue.id, target);
  }
}

async function accept(spec: TaskActionSpec): Promise<void> {
  const todo = await resolvePendingTodo(spec.itemKey);
  if (spec.toThread === TASK_ACTION_TO_THREAD.THIS) {
    return acceptTodo(todo, spec.threadId || null, KEEP_EXEC_CAP);
  }
  return acceptElsewhere(todo, spec.toThread === TASK_ACTION_TO_THREAD.NEW);
}

async function decline(spec: TaskActionSpec): Promise<void> {
  const todo = await resolvePendingTodo(spec.itemKey);
  if (todo.kind === "offer") {
    await colleagueAction(todo.offer.shareUuid, ASSIGNEE_ACTION.decline, spec.reason);
    void usePendingOffersStore.getState().resolve(todo.offer.shareUuid);
    return;
  }
  if (todo.kind === "intake") {
    await useIntakeStore.getState().reject(todo.item.id, spec.reason);
    return;
  }
  // 被拒回来的那条没有「拒绝」（宿主出卡前已回 UNSUPPORTED）；万一走到这里也不动它。
  throw new TaskActionError(TASK_ACTION_CODE.NOT_PENDING);
}

const NO_MESSAGE: SentMessage = { text: "", failedCode: "" };

/**
 * 通过之后把留言作为一条回复发到这条派任务；失败只记码，不回滚「通过」。按 ① 的约定：总是带接收人
 * `to_user_uuid`（private 多收件人时必填）；不传 `author_kind`，按本人发（留言是本人在卡上确认过的）；
 * 一次通过只发一次、不自动重试，故幂等键每次通过生成一个。
 */
async function sendApproveComment(target: ReviewTarget, body: string): Promise<SentMessage> {
  try {
    await TEAM_SHARE.sendReply({
      shareUuid: target.shareUuid,
      body,
      toUserUuid: target.assigneeUserUuid,
    });
    return { text: body, failedCode: "" };
  } catch (error) {
    return { text: body, failedCode: TEAM_SHARE.errorCodeOf(error) };
  }
}

async function review(spec: TaskActionSpec, approve: boolean): Promise<SentMessage> {
  const text = (approve ? spec.comment : spec.reason).trim();
  if (spec.reviewVia === TASK_REVIEW_VIA.COLLEAGUE) {
    const action: AssignerAction = approve ? ASSIGNER_ACTION.approve : ASSIGNER_ACTION.return;
    const target = await reviewTarget(spec.issueId);
    await colleagueAction(target.shareUuid, action, assignerText(action, text));
    void useIssuesStore.getState().refresh();
    if (!approve || !text) return { text, failedCode: "" };
    return sendApproveComment(target, text);
  }
  if (spec.reviewVia === TASK_REVIEW_VIA.THREAD) {
    await useIssuesStore.getState().review(spec.issueId, approve, text);
    return { text, failedCode: "" };
  }
  throw new TaskActionError(TASK_ACTION_CODE.NOT_PENDING);
}

/** 失败 → 错误码。 */
export function taskActionCodeOf(error: unknown): string {
  if (error instanceof TaskActionError) return error.code;
  if (error instanceof TodoAcceptedWithoutIssueError)
    return TASK_ACTION_CODE.ACCEPTED_WITHOUT_ISSUE;
  if (CommandError.is(error) && error.code) return error.code;
  return TASK_ACTION_CODE.FAILED;
}

async function perform(spec: TaskActionSpec): Promise<SentMessage> {
  switch (spec.action) {
    case TASK_ACTION.ACCEPT:
      await accept(spec);
      return NO_MESSAGE;
    case TASK_ACTION.DECLINE:
      await decline(spec);
      return NO_MESSAGE;
    case TASK_ACTION.APPROVE:
      return review(spec, true);
    case TASK_ACTION.RETURN:
      return review(spec, false);
  }
}

export interface TaskActionOutcome {
  marker: string;
  receipt: string;
}

/**
 * 执行本人确认的动作，不抛错：成功回 `task_action_done` + 回执（验收时追加实际发出的留言），失败回
 * `task_action_failed` + `CODE: 说明`。`spec` 里的留言已是本人在卡上确认过的原文。
 */
export async function runTaskAction(spec: TaskActionSpec): Promise<TaskActionOutcome> {
  try {
    const sent = await perform(spec);
    return {
      marker: TASK_ACTION_MARKER.DONE,
      receipt: appendMessageReceipt(doneReceipt(spec), sent),
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "";
    return {
      marker: TASK_ACTION_MARKER.FAILED,
      receipt: failedReceipt(taskActionCodeOf(error), detail),
    };
  }
}
