/**
 * 「处理同事任务」确认卡要动的那一条：按 sidecar 给的 `item_key` / `issue_id` 在待办页的三个
 * store 里找到原对象（找不到先各刷新一次再找）。只读，不改任何状态。
 *
 * `item_key` 是 `<来源>:<原始 id>`（宿主 `pending_item.rs` 的 `pending_key`）：
 * - `colleague_task` → 同事派来、还没接受的（`usePendingOffersStore`，原始 id 是 shareUuid）；
 * - `declined_back` → 我派给同事、被拒回来的（`useIssuesStore`，原始 id 是任务 id）；
 * - 其余来源（同事请 Agent 做事、同事转发加入待办、外部、Agent 提议）都在待接入
 *   （`useIntakeStore`，原始 id 是 intake id），只有还在 pending 的才算。
 */
import type { IntakeItem, IssueRecord } from "../../../generated/commands";
import { isDeclinedBack } from "../colleague/assignerStatus";
import { colleagueInfoOf } from "../colleague/kindGuards";
import type { PendingOffer } from "../colleague/pendingOffers";
import { usePendingOffersStore } from "../colleague/pendingOffersStore";
import { useIntakeStore } from "../intake/intakeStore";
import { useIssuesStore } from "../issuesStore";
import type { TodoCandidate } from "../../chat/example-prompts/todoCandidates";
import { TaskActionError, TASK_ACTION_CODE } from "./taskActionErrors";
import { PENDING_SOURCE, splitPendingKey } from "./taskActionKey";

const INTAKE_PENDING_STATE = "pending";

async function findWithRefresh<T>(
  find: () => T | undefined,
  refresh: () => Promise<void>,
): Promise<T | undefined> {
  const hit = find();
  if (hit !== undefined) return hit;
  await refresh();
  return find();
}

function findOffer(shareUuid: string): Promise<PendingOffer | undefined> {
  const store = usePendingOffersStore;
  return findWithRefresh(
    () => store.getState().offers.find((offer) => offer.shareUuid === shareUuid),
    () => store.getState().refresh(),
  );
}

function findIntake(id: string): Promise<IntakeItem | undefined> {
  const store = useIntakeStore;
  return findWithRefresh(
    () => store.getState().listing?.items.find((item) => item.id === id),
    () => store.getState().refresh(),
  );
}

function findIssue(id: string): Promise<IssueRecord | undefined> {
  const store = useIssuesStore;
  return findWithRefresh(
    () => store.getState().issues.find((issue) => issue.id === id),
    () => store.getState().refresh(),
  );
}

const notPending = () => new TaskActionError(TASK_ACTION_CODE.NOT_PENDING);

/** `item_key` → 待办页的条目（和待办卡「接收」用同一种形状，直接交给 `acceptTodo`）。 */
export async function resolvePendingTodo(itemKey: string): Promise<TodoCandidate> {
  const key = splitPendingKey(itemKey);
  if (!key) throw new TaskActionError(TASK_ACTION_CODE.TARGET_MISSING);
  if (key.source === PENDING_SOURCE.COLLEAGUE_TASK) {
    const offer = await findOffer(key.rawId);
    if (!offer) throw notPending();
    return { id: itemKey, kind: "offer", accept: "confirm", offer };
  }
  if (key.source === PENDING_SOURCE.DECLINED_BACK) {
    const issue = await findIssue(key.rawId);
    if (!issue || !isDeclinedBack(issue)) throw notPending();
    return { id: itemKey, kind: "declined", accept: "direct", issue };
  }
  const item = await findIntake(key.rawId);
  if (!item || item.state !== INTAKE_PENDING_STATE) throw notPending();
  return { id: itemKey, kind: "intake", accept: "confirm", item };
}

/** 同事交回、等我验收的任务：派任务的 shareUuid 与接收人（留言回复带 `to_user_uuid` 用）。 */
export interface ReviewTarget {
  shareUuid: string;
  assigneeUserUuid: string;
}

/** 找这条待验收任务的派任务信息；找不到算「不在等」。 */
export async function reviewTarget(issueId: string): Promise<ReviewTarget> {
  const issue = await findIssue(issueId);
  const info = issue ? colleagueInfoOf(issue) : null;
  if (!info?.shareUuid) throw notPending();
  return { shareUuid: info.shareUuid, assigneeUserUuid: info.assigneeUserUuid };
}
