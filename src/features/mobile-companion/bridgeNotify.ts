/**
 * 系统通知（docs/手机随行配对方案.md §6.8）：手机没连着时，出现待处理项、对话跑完，经宿主
 * 提醒一句（交过中转句柄的手机走中转，其余直连 APNs）。连着的手机由宿主跳过。
 *
 * 只在「有中转句柄，或导入了推送密钥且有手机上报过 token」时工作；重新启用先静默建基线。
 * 不复用 `currentView()`：它会推进 phase 的限流状态，这里只需要待处理项和是否在跑。
 *
 * 对话正常停下时的标题和桌面系统通知是同一套：已回复 / 等你确认 / 任务完成，判定与文案都取自
 * `desktop-notification/turnSummaryTitle`，这里不另写。推送 kind 仍是 `done`。
 * 定时到点发起的一轮改用定时收件箱的叫法（「定时任务已完成：<名称>」，见 `scheduledPushTitle`）。
 * 被中止的一轮（用户点停止、撤回等）和桌面通知一样不推；出错照旧推「运行失败」。
 * 例外：定时轮超过运行上限被自动中止，推「定时任务失败：<名称>」（见 `scheduledRunTimeout`）。
 *
 * 宿主投影时不在这里推：宿主 `mobile/push_watch.rs` 按提醒总线推，与纯终端同一套。
 */
import { getMobilePushKeyStatus, notifyMobile } from "../../api/mobile";
import { logger } from "../../platform/log";
import { tKb } from "../../i18n/t";
import { useChatStore } from "../../stores/chatStore";
import { currentAccountScopeGeneration } from "../../platform/accountScope";
import type { ChatState } from "../../stores/chatState";
import { NotifyChanges } from "./notifyChanges";
import { cardVersion } from "../../stores/segmentFacts";
import { lastTurnAborted } from "../desktop-notification/abortedTurns";
import { turnSummaryText } from "../desktop-notification/turnSummaryText";
import { lastTurnTitleKey } from "../desktop-notification/turnSummaryTitle";
import { usePendingQuestionsStore } from "../issues/questions/pendingQuestionsStore";
import { segmentsOf } from "./bridgeView";
import { isPushableDecision, type DecisionDelta } from "./bridgeDecisions";
import { NEED_DECISION, needsOf } from "./snapshot";
import { PUSH_KIND } from "./pushKind";
import { hostProjection } from "./projectionSource";
import { scheduledPushTitle } from "./scheduledPushTitle";
import {
  keepScheduledRunTimeout,
  resetScheduledRunTimeouts,
  takeScheduledRunTimeoutTitle,
  watchScheduledRunTimeouts,
} from "./scheduledRunTimeout";
import type { PushKind } from "../../generated/commands";
import type { ChatSegment } from "../../entities/chat/types";

/** 状态变化合并检查的间隔。 */
const CHECK_MS = 1_000;

type NotifyState = {
  armed: boolean;
  /** 第一次检查只建基线，不发。 */
  primed: boolean;
  needs: Map<string, Set<string>>;
  generation: number;
  running: Set<string>;
  /**
   * 待确定表是异步读的：第一次读到（store loaded）时只建基线，免得启动 / 换号后把已有的
   * 待答问题当新的推一遍。
   */
  decisionsPrimed: boolean;
  decisions: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
  /** 停止留意超时的定时轮；没在留意时为 null。 */
  stopTimeoutWatch: (() => void) | null;
};

const state: NotifyState = {
  armed: false,
  primed: false,
  needs: new Map(),
  generation: -1,
  running: new Set(),
  decisionsPrimed: false,
  decisions: new Set(),
  timer: null,
  stopTimeoutWatch: null,
};

type Notice = {
  conversationId: string;
  title: string;
  body: string;
  kind: PushKind;
  /** 只有审批 / 提问带。 */
  needId: string | null;
};

/** 对话正常停下时的标题：定时轮用定时收件箱的叫法，其余和桌面系统通知同一套。 */
function endedTitle(segments: readonly ChatSegment[] | undefined): string {
  return scheduledPushTitle(segments) ?? turnSummaryText(lastTurnTitleKey(segments));
}

type NeedKey = Pick<ReturnType<typeof needsOf>[number], "id" | "kind">;
const needKeys = new WeakMap<object, NeedKey[]>();

/** 只缓存通知用的类型和标识，不留正文、审批输入、标题或过期时间。 */
function notificationNeeds(
  thread: Parameters<typeof needsOf>[0],
  segments: readonly ChatSegment[] | undefined,
): readonly NeedKey[] {
  if (!segments?.length) return needsOf(thread, segments);
  const version = cardVersion(segments);
  const cached = needKeys.get(version);
  if (cached) return cached;
  const keys = needsOf(thread, segments).map(({ id, kind }) => ({ id, kind }));
  needKeys.set(version, keys);
  return keys;
}

const queue = new NotifyChanges();

/** 全量仅用于建基线和手动核对；订阅传入合并后的 dirty ids。 */
export function collectNotices(dirty?: ReadonlySet<string>): Notice[] {
  const chat = useChatStore.getState();
  const notices: Notice[] = [];
  if (!dirty) queue.index(chat.threads);
  const ids = dirty ?? new Set([...state.needs.keys(), ...state.running, ...queue.listed.keys()]);
  for (const id of ids) {
    const thread = queue.listed.get(id);
    const previous = state.needs.get(id);
    state.needs.delete(id);
    if (!thread) {
      state.running.delete(id);
      takeScheduledRunTimeoutTitle(id);
      continue;
    }
    const label = thread.title || tKb("channel.mobile.notify.untitled");
    const segments = segmentsOf(thread.id);
    for (const need of notificationNeeds(thread, segments)) {
      if (!state.needs.has(id)) state.needs.set(id, new Set());
      state.needs.get(id)?.add(need.id);
      if (state.primed && !previous?.has(need.id)) {
        const kind = need.kind === PUSH_KIND.APPROVAL ? PUSH_KIND.APPROVAL : PUSH_KIND.QUESTION;
        notices.push({
          conversationId: thread.id,
          title: tKb(`channel.mobile.notify.${kind}`),
          body: label,
          kind,
          needId: need.id,
        });
      }
    }
    const streaming = chat.streamingByThread[thread.id];
    if (streaming) {
      state.running.add(thread.id);
      keepScheduledRunTimeout(thread.id, streaming.streamId);
      continue;
    }
    // 停下就取走超时记号，不留到下一轮。
    const timedOutTitle = takeScheduledRunTimeoutTitle(thread.id);
    if (!state.running.delete(thread.id) || !state.primed) continue;
    // 超时被自动中止的定时轮不是用户停的，和出错一样按失败推。
    const failed = timedOutTitle !== null || Boolean(chat.errorNoticeByThread[thread.id]);
    // 被中止的一轮不推：用户刚亲手停下，不需要再被告知。
    if (!failed && lastTurnAborted(thread.id)) continue;
    const failedTitle = timedOutTitle ?? tKb("channel.mobile.notify.failed");
    notices.push({
      conversationId: thread.id,
      title: failed ? failedTitle : endedTitle(segments),
      body: label,
      kind: failed ? PUSH_KIND.FAILED : PUSH_KIND.DONE,
      needId: null,
    });
  }
  state.primed = true;
  state.generation = currentAccountScopeGeneration();
  if (!dirty || queue.decisions.size) notices.push(...decisionNotices(!dirty));
  queue.clear();
  return notices;
}

/** 新出现的待确定项按提问类推送；agent_card 镜像由原提问卡推过，不重复。 */
function decisionNotices(full: boolean): Notice[] {
  const store = usePendingQuestionsStore.getState();
  if (!store.loaded) {
    state.decisionsPrimed = false;
    state.decisions.clear();
    return [];
  }
  const notices: Notice[] = [];
  const decisions = full ? new Set<string>() : state.decisions;
  if (full) {
    queue.decisions.clear();
    for (const item of store.items) queue.decisions.set(item.question.id, item);
  }
  for (const [id, item] of queue.decisions) {
    const needId = `${NEED_DECISION}${id}`;
    if (!item) {
      decisions.delete(needId);
      continue;
    }
    const known = state.decisions.has(needId);
    decisions.add(needId);
    if (!state.decisionsPrimed || known || !isPushableDecision(item)) {
      continue;
    }
    notices.push({
      conversationId: item.question.master_thread_id,
      title: tKb(`channel.mobile.notify.${PUSH_KIND.QUESTION}`),
      body: item.master_title || tKb("channel.mobile.notify.untitled"),
      kind: PUSH_KIND.QUESTION,
      needId,
    });
  }
  state.decisions = decisions;
  state.decisionsPrimed = true;
  return notices;
}

function check(): void {
  state.timer = null;
  if (!canNotify()) return;
  if (state.generation !== currentAccountScopeGeneration()) return scheduleNotifyCheck();
  for (const notice of collectNotices(queue.all ? undefined : queue.dirty)) {
    notifyMobile(
      notice.conversationId,
      notice.title,
      notice.body,
      notice.kind,
      notice.needId,
    ).catch((error) => logger.warn("[mobile] notify failed", error));
  }
}

function canNotify(): boolean {
  if (state.armed && currentAccountScopeGeneration() >= 0 && !hostProjection()) return true;
  if (state.primed || state.timer || state.stopTimeoutWatch) suspendChecks();
  return false;
}

export function scheduleNotifyCheck(
  next?: ChatState | { decisions: DecisionDelta },
  prev?: ChatState,
): void {
  if (!canNotify()) return;
  if (state.primed && state.generation !== currentAccountScopeGeneration()) suspendChecks();
  state.stopTimeoutWatch ??= watchScheduledRunTimeouts();
  if (!state.primed) {
    collectNotices();
    return;
  }
  if (next && "decisions" in next) {
    const { loaded, added, removed } = next.decisions;
    if (!loaded || !state.decisionsPrimed) {
      decisionNotices(true);
      queue.decisions.clear();
      return;
    }
    for (const item of added) queue.decisions.set(item.question.id, item);
    for (const id of removed) queue.decisions.set(id, null);
  } else if (next && prev) queue.mark(next, prev);
  else queue.all = true;
  if (state.timer || (!queue.all && !queue.dirty.size && !queue.decisions.size)) return;
  state.timer = setTimeout(check, CHECK_MS);
}

let refreshVersion = 0;

/** 推送密钥或 token 变了（`mobile://devices-changed`）时重读一次。 */
export async function refreshNotifyArmed(): Promise<void> {
  const version = ++refreshVersion;
  const generation = currentAccountScopeGeneration();
  const status = await getMobilePushKeyStatus();
  if (version !== refreshVersion || generation !== currentAccountScopeGeneration()) return;
  if (state.generation !== generation && state.primed) suspendChecks();
  state.armed =
    status.relay_device_ids.length > 0 || (status.configured && status.device_ids.length > 0);
  if (!canNotify() || state.primed) return;
  // 在启用边界建好基线。不能延后到下一次变化，否则第一条真正的新审批会被吞掉。
  scheduleNotifyCheck();
}

function suspendChecks(): void {
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
  state.stopTimeoutWatch?.();
  state.stopTimeoutWatch = null;
  resetScheduledRunTimeouts();
  state.primed = false;
  queue.listed.clear();
  queue.clear();
  state.needs.clear();
  state.running.clear();
  state.decisionsPrimed = false;
  state.decisions.clear();
}

export function stopNotify(): void {
  refreshVersion += 1;
  state.armed = false;
  suspendChecks();
}

/** 测试用。 */
export function resetNotifyForTest(armed = false): void {
  stopNotify();
  state.armed = armed;
}
