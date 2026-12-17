/**
 * 待办卡的候选（方案 §3.1、§3.3）：只列「能交给这个对话去做」的三类，纯函数，不碰 store 与 IPC。
 *
 * 顺序和快捷面板一致：同事派来、还没接受的（等得最久的在前）→ 待接入（不含折叠的外部单）→
 * 派给同事被拒、回到我手上的。等你回答、等你批准这些已经属于别的对话，不上卡片（Q1 已答：不上）。
 */
import type { IntakeItem, IssueRecord } from "../../../generated/commands";
import { isDeclinedBack } from "../../issues/colleague/assignerStatus";
import type { PendingOffer } from "../../issues/colleague/pendingOffers";
import { intakeHeadline } from "../../issues/intake/intakeLogic";
import { isNotifyQuiet } from "../../issues/intake/notifyQuiet";
import { groupIssues } from "../../issues/issueLogic";

const INTAKE_PENDING_STATE = "pending";

/**
 * 点「接收」怎么交：
 * - direct：一键交出（Agent 建议、被拒回来的）；
 * - confirm：先弹确认框（外部来源、同事派来）；
 * - view：只能本人做（外部来源但宿主不许交给 Agent），按钮换成「去看看」。
 */
export type TodoAcceptMode = "direct" | "confirm" | "view";

export type TodoCandidate =
  | { id: string; kind: "offer"; accept: TodoAcceptMode; offer: PendingOffer }
  | { id: string; kind: "intake"; accept: TodoAcceptMode; item: IntakeItem }
  | { id: string; kind: "declined"; accept: TodoAcceptMode; issue: IssueRecord };

export type TodoKind = TodoCandidate["kind"];

/** 卡片 id：`todo:<类>:<原 id>`（FLIP 补位、稍后、接收状态都按它对应）。 */
export function todoCardId(kind: TodoKind, rawId: string): string {
  return `todo:${kind}:${rawId}`;
}

/** 待接入怎么交：Agent 来源一键交出；外部来源宿主允许时要确认，不允许只能去看看。 */
export function intakeAcceptMode(
  item: Pick<IntakeItem, "agent" | "handoffAllowed">,
): TodoAcceptMode {
  if (item.agent) return "direct";
  return item.handoffAllowed ? "confirm" : "view";
}

export interface TodoCandidateInput {
  offers: readonly PendingOffer[];
  intake: readonly IntakeItem[];
  issues: readonly IssueRecord[];
}

function isListedIntake(item: IntakeItem): boolean {
  return item.state === INTAKE_PENDING_STATE && !isNotifyQuiet(item);
}

export function todoCandidatesOf(input: TodoCandidateInput): TodoCandidate[] {
  const offers = input.offers.map(
    (offer): TodoCandidate => ({
      id: todoCardId("offer", offer.shareUuid),
      kind: "offer",
      accept: "confirm",
      offer,
    }),
  );
  const intake = input.intake.filter(isListedIntake).map(
    (item): TodoCandidate => ({
      id: todoCardId("intake", item.id),
      kind: "intake",
      accept: intakeAcceptMode(item),
      item,
    }),
  );
  const needsMe = groupIssues(input.issues).needsMe;
  const declined = needsMe.filter(isDeclinedBack).map(
    (issue): TodoCandidate => ({
      id: todoCardId("declined", issue.id),
      kind: "declined",
      accept: "direct",
      issue,
    }),
  );
  return [...offers, ...intake, ...declined];
}

/** 正在接收、退场没播完的（held）数据里先没了，也按上一次的位置插回去，免得卡片一下子跳掉。 */
export function keepHeldTodos(
  fresh: readonly TodoCandidate[],
  previous: readonly TodoCandidate[],
  held: ReadonlySet<string>,
): TodoCandidate[] {
  const freshIds = new Set(fresh.map((todo) => todo.id));
  const result = [...fresh];
  previous.forEach((todo, index) => {
    if (held.has(todo.id) && !freshIds.has(todo.id)) {
      result.splice(Math.min(index, result.length), 0, todo);
    }
  });
  return result;
}

/** 卡片标题（最多两行）。 */
export function todoTitle(todo: TodoCandidate): string {
  switch (todo.kind) {
    case "offer":
      return todo.offer.title;
    case "intake":
      return intakeHeadline(todo.item);
    case "declined":
      return todo.issue.title;
  }
}
