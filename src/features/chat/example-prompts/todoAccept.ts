/**
 * 待办卡「接收」（方案 §3.3）：交给当前对话，只调现有命令，不新增宿主接口。
 *
 * - 同事派来、还没接受的：先替本人接受（`issue_colleague_task_action`），再把建好的待办改派给本对话；
 * - 待接入：`issue_intake_accept`，负责人 = 本对话（existingThread）。Agent 来源沿用它建议的验收人；
 *   外部来源和待接入详情里一样，验收人是本人、档位取封顶内最高的一档，勾了才放开执行封顶；
 * - 派给同事被拒、回到我手上的：`issue_reassign` 改派给本对话。
 *
 * 空白草稿对话（threadId 还是空的，风险 R3）：先按「用户自己从草稿发消息」的同一套做法把草稿落成真对话
 * （新建、迁走草稿上的插件 / 安全档 / 档位 / 项目和输入框里的字，正看着草稿就切过去），等宿主落库和
 * 安全档写入都完成，再按 existingThread 交出去。落库失败就什么都不交。
 */
import type { IntakeAcceptInput, IntakeItem } from "../../../generated/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { pendingNewThreadReady } from "../../../stores/chatActions/draftAdoption";
import { useChatStore } from "../../../stores/chatStore";
import type { AssigneeValue } from "../../issues/assigneeValue";
import type { PendingOffer } from "../../issues/colleague/pendingOffers";
import { usePendingOffersStore } from "../../issues/colleague/pendingOffersStore";
import { ASSIGNEE_ACTION } from "../../issues/colleague/taskActionConstants";
import { handoffPicker, intakeTierCap } from "../../issues/intake/handoffLogic";
import { acceptPick, pickerFromSuggestion, tiersUpTo } from "../../issues/intake/intakeLogic";
import { useIntakeStore } from "../../issues/intake/intakeStore";
import { useIssuesStore } from "../../issues/issuesStore";
import { adoptDraftAsThread } from "../../plugin-workspace/agentLite/workspaceSurface";
import type { TodoCandidate } from "./todoCandidates";

/** 首发前要等的在途写入有两步：宿主落库、草稿安全档写入（`pendingNewThreadReady` 一次只给一个）。 */
const NEW_THREAD_READY_STEPS = 2;
const EXISTING_THREAD = "existingThread";

/** 接受成功、本机待办没建好（宿主的补建路径还能救）：界面给「去看看」。 */
export class TodoAcceptedWithoutIssueError extends Error {
  constructor() {
    super("colleague task accepted but no local issue");
    this.name = "TodoAcceptedWithoutIssueError";
  }
}

export interface TodoAcceptOptions {
  /** 外部来源：允许在本机执行命令和联网（确认框里默认不勾）。 */
  allowExec: boolean;
}

/** 当前对话的 id；草稿就先落成真对话。 */
export async function ensureConversationThread(threadId: string | null): Promise<string> {
  if (threadId) return threadId;
  const chat = useChatStore.getState();
  const created = chat.createThread(chat.draftWorkspaceUuid, undefined, { activate: false });
  adoptDraftAsThread(created);
  for (let step = 0; step < NEW_THREAD_READY_STEPS; step += 1) {
    const ready = pendingNewThreadReady(created);
    if (!ready) break;
    await ready;
  }
  return created;
}

function toThread(base: AssigneeValue, threadId: string): AssigneeValue {
  return { ...base, assignee: EXISTING_THREAD, assigneeThread: threadId };
}

function intakeInput(
  item: IntakeItem,
  threadId: string,
  options: TodoAcceptOptions,
): IntakeAcceptInput {
  if (item.agent) return acceptPick(toThread(pickerFromSuggestion(item.agent), threadId));
  const picked = toThread(handoffPicker(), threadId);
  const tiers = tiersUpTo(intakeTierCap(item, picked));
  return {
    ...acceptPick(picked),
    maxTier: tiers[tiers.length - 1] ?? item.capTier,
    ...(options.allowExec ? { allowExec: true } : {}),
  };
}

async function acceptOffer(offer: PendingOffer, threadId: string): Promise<void> {
  const result = await invokeCmd(CMD.ISSUE_COLLEAGUE_TASK_ACTION, {
    input: { shareUuid: offer.shareUuid, action: ASSIGNEE_ACTION.accept, text: null },
    scopeToken: requireAccountScopeToken(),
  });
  void usePendingOffersStore.getState().resolve(offer.shareUuid);
  if (!result.issue) throw new TodoAcceptedWithoutIssueError();
  const issues = useIssuesStore.getState();
  await issues.reassign(result.issue.id, { kind: "agent", assigneeThreadId: threadId });
}

export async function acceptTodo(
  todo: TodoCandidate,
  threadId: string | null,
  options: TodoAcceptOptions,
): Promise<void> {
  const target = await ensureConversationThread(threadId);
  switch (todo.kind) {
    case "offer":
      return acceptOffer(todo.offer, target);
    case "intake": {
      const intake = useIntakeStore.getState();
      await intake.accept(todo.item.id, intakeInput(todo.item, target, options));
      return;
    }
    case "declined": {
      const issues = useIssuesStore.getState();
      return issues.reassign(todo.issue.id, { kind: "agent", assigneeThreadId: target });
    }
  }
}
