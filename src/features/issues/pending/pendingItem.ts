/**
 * 「待接受」统一条目：把三条「变成待办」的路（同事派来的任务、待接入、被拒绝回到我手上的）映射成同一种
 * 条目，待办页的合并列表用它。纯函数，不碰 store 与 IPC。
 *
 * 数据源都是现成的：`pendingOffersStore`（派来的任务）、待接入列表、任务列表。这里不改任何接受、
 * 拒绝的逻辑，也不决定执行档位：接受以后能不能运行命令和联网仍由宿主按派发人现算
 * （`issues/exec_cap_choice.rs`），和从哪个入口接受无关。
 *
 * 自动接收只有一种：命中待接入规则、宿主已经建成任务的单（`decidedBy = auto`）。它们以
 * `auto_accepted` 列出，不算待处理。同事派来的任务没有自动接收，一律是 `pending`。
 *
 * 宿主的 `issue list_inbox` 按同一规则实现，两边对照金样
 * `src-tauri/tests/fixtures/issue_pending_item_cases.json`。
 */
import type { IntakeItem, IssueRecord } from "../../../generated/commands";
import { isDeclinedBack } from "../colleague/assignerStatus";
import { colleagueInfoOf } from "../colleague/kindGuards";
import { visibleOffers, type PendingOffer } from "../colleague/pendingOffers";
import { COLLEAGUE_SOURCE, READABLE_ACTOR_SOURCES } from "../intake/constants";
import { intakeHeadline } from "../intake/intakeLogic";
import { isNotifyQuiet } from "../intake/notifyQuiet";
import { isRecentAutoAccepted } from "./autoAccepted";
import {
  AGENT_INTAKE_SOURCE,
  INTAKE_STATE_PENDING,
  PENDING_AUTO_REASON,
  PENDING_FROM_KIND,
  PENDING_KEY_SEPARATOR,
  PENDING_SOURCE,
  PENDING_STATE,
  PENDING_STATE_RANK,
  type PendingAutoReason,
  type PendingFromKind,
  type PendingSource,
  type PendingState,
} from "./pendingItemConstants";

/** 这条对应的原始记录；按来源只有其中一个。 */
export interface PendingItemRef {
  intakeId?: string;
  shareUuid?: string;
  issueId?: string;
}

export interface PendingItemFrom {
  kind: PendingFromKind;
  /** 只有同事才给；外部来源的裸 id 不往外带。 */
  uuid?: string;
  /** 显示名；取不到为空串，界面按来源写兜底文字。 */
  display: string;
}

export interface PendingItem {
  key: string;
  source: PendingSource;
  ref: PendingItemRef;
  /** 同事或外部写的，界面只按纯文本显示。 */
  title: string;
  from: PendingItemFrom;
  /** 毫秒。 */
  createdAt: number;
  dueAt: number | null;
  state: PendingState;
  /** 只有 `auto_accepted` 才有。 */
  autoReason?: PendingAutoReason;
  /** `auto_accepted` 时宿主建好的本地任务。 */
  issueId?: string;
  /**
   * 观察模式下宿主记的「自动模式下会接收」。只有 `pending` 且为真才带；它只是一个提示，
   * 这条仍然等本人点接受或拒绝，照常计入件数。
   */
  wouldAccept?: true;
}

export interface PendingItemInput {
  /** 同事派来、还没接受的任务。 */
  offers: readonly PendingOffer[];
  /** 待接入列表；要看到自动接收的单，得是含已处理的那份。 */
  intake: readonly IntakeItem[];
  issues: readonly IssueRecord[];
  /** 现在的时间（毫秒），用来算自动接收的保留期。 */
  now: number;
}

export function pendingKey(source: PendingSource, rawId: string): string {
  return [source, rawId].join(PENDING_KEY_SEPARATOR);
}

/**
 * 待接入单属于哪种来源。同事来源分两种：带请求 id 的是「同事请 Agent 做事」，不带的是转发
 * 「加入待办」。列表项不带请求 id，用宿主给的 `handoffAllowed` 区分：同事来源只有带请求 id
 * （`trigger_ref`）时宿主才不许交给 Agent（`intake/handoff_rules.rs`）。
 */
export function intakePendingSource(
  item: Pick<IntakeItem, "source" | "handoffAllowed">,
): PendingSource {
  if (item.source === AGENT_INTAKE_SOURCE) return PENDING_SOURCE.agentProposal;
  if (item.source !== COLLEAGUE_SOURCE) return PENDING_SOURCE.external;
  return item.handoffAllowed ? PENDING_SOURCE.colleagueShare : PENDING_SOURCE.colleagueRequest;
}

function intakeFrom(item: IntakeItem, source: PendingSource): PendingItemFrom {
  const display = item.actorDisplay?.trim() ?? "";
  if (source === PENDING_SOURCE.agentProposal) return { kind: PENDING_FROM_KIND.agent, display };
  if (source === PENDING_SOURCE.external) {
    const readable = READABLE_ACTOR_SOURCES.includes(item.source) ? item.actor.trim() : "";
    return { kind: PENDING_FROM_KIND.external, display: display || readable };
  }
  const uuid = item.actor.trim();
  return uuid
    ? { kind: PENDING_FROM_KIND.colleague, uuid, display }
    : { kind: PENDING_FROM_KIND.colleague, display };
}

function intakeStateOf(item: IntakeItem, now: number): PendingState | null {
  if (item.state === INTAKE_STATE_PENDING) return PENDING_STATE.pending;
  return isRecentAutoAccepted(item, now) ? PENDING_STATE.autoAccepted : null;
}

function fromIntake(item: IntakeItem, now: number): PendingItem | null {
  // 折叠的外部单不进列表，和待办页、待办卡现在的口径一致。
  if (isNotifyQuiet(item)) return null;
  const state = intakeStateOf(item, now);
  if (!state) return null;
  const source = intakePendingSource(item);
  const base: PendingItem = {
    key: pendingKey(source, item.id),
    source,
    ref: { intakeId: item.id },
    title: intakeHeadline(item),
    from: intakeFrom(item, source),
    createdAt: item.createdAt,
    dueAt: item.agent?.dueAt ?? null,
    state,
  };
  if (state !== PENDING_STATE.autoAccepted) {
    return item.wouldAccept ? { ...base, wouldAccept: true } : base;
  }
  // 已经自动接收的不再带「会接收」：那是接收之前的提示。
  const auto: PendingItem = { ...base, autoReason: PENDING_AUTO_REASON.intakeRule };
  return item.issueId ? { ...auto, issueId: item.issueId } : auto;
}

function fromOffer(offer: PendingOffer): PendingItem {
  const display = offer.assignerName.trim();
  return {
    key: pendingKey(PENDING_SOURCE.colleagueTask, offer.shareUuid),
    source: PENDING_SOURCE.colleagueTask,
    ref: { shareUuid: offer.shareUuid },
    title: offer.title,
    from: offer.assignerUuid
      ? { kind: PENDING_FROM_KIND.colleague, uuid: offer.assignerUuid, display }
      : { kind: PENDING_FROM_KIND.colleague, display },
    createdAt: offer.createdAt,
    // 截止时间在任务正文里，收件箱列表项不带。
    dueAt: null,
    state: PENDING_STATE.pending,
  };
}

/** 被拒绝回到我手上的：发起人写拒绝的那位同事，时间取拒绝的时间。 */
function fromDeclined(issue: IssueRecord): PendingItem {
  const info = colleagueInfoOf(issue);
  const display = info?.assigneeDisplay.trim() ?? "";
  return {
    key: pendingKey(PENDING_SOURCE.declinedBack, issue.id),
    source: PENDING_SOURCE.declinedBack,
    ref: { issueId: issue.id },
    title: issue.title,
    from: info?.assigneeUserUuid
      ? { kind: PENDING_FROM_KIND.colleague, uuid: info.assigneeUserUuid, display }
      : { kind: PENDING_FROM_KIND.colleague, display },
    // 宿主的 `status_at` 是毫秒，取不到远端时间时已经用本机时间兜底。
    createdAt: info?.statusAt ?? issue.updatedAt,
    dueAt: issue.dueAt,
    state: PENDING_STATE.pending,
  };
}

/** 待处理的在前；同一状态里等得久的在前；时间相同按 key 的码位顺序，保证两端顺序一致。 */
function byStateThenWaiting(a: PendingItem, b: PendingItem): number {
  return (
    PENDING_STATE_RANK[a.state] - PENDING_STATE_RANK[b.state] ||
    a.createdAt - b.createdAt ||
    Number(a.key > b.key) - Number(a.key < b.key)
  );
}

/**
 * 全部「待接受」条目。派来的任务如果已经有一条待处理的待接入代表它（老数据里先点过「加入待办」），
 * 只留待接入那一条，不重复列。
 */
export function pendingItemsOf(input: PendingItemInput): PendingItem[] {
  const offers = visibleOffers(input.offers, input.intake).map(fromOffer);
  const intake = input.intake.flatMap((item) => fromIntake(item, input.now) ?? []);
  const declined = input.issues.filter(isDeclinedBack).map(fromDeclined);
  return [...offers, ...intake, ...declined].sort(byStateThenWaiting);
}

export function isAwaitingDecision(item: PendingItem): boolean {
  return item.state === PENDING_STATE.pending;
}

/** 拆成两段：等我点接受或拒绝的，和已经自动接收的。各自保持原顺序。 */
export function splitPendingItems(items: readonly PendingItem[]): {
  pending: PendingItem[];
  autoAccepted: PendingItem[];
} {
  return {
    pending: items.filter(isAwaitingDecision),
    autoAccepted: items.filter((item) => !isAwaitingDecision(item)),
  };
}

/** 角标只数等我处理的；自动接收的不算。 */
export function pendingDecisionCount(items: readonly PendingItem[]): number {
  return items.filter(isAwaitingDecision).length;
}
