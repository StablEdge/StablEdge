/**
 * 系统通知（docs/手机随行配对方案.md §6.8）：手机没连着时，出现待处理项、对话跑完，经宿主
 * 提醒一句（交过中转句柄的手机走中转，其余直连 APNs）。连着的手机由宿主跳过。
 *
 * 只在「有中转句柄，或导入了推送密钥且有手机上报过 token」时工作；其余时间只维护基线。
 * 不复用 `currentView()`：它会推进 phase 的限流状态，这里只需要待处理项和是否在跑。
 *
 * 对话正常停下时的标题和桌面系统通知是同一套：已回复 / 等你确认 / 任务完成，判定与文案都取自
 * `desktop-notification/turnSummaryTitle`，这里不另写。推送 kind 仍是 `done`。
 * 定时到点发起的一轮改用定时收件箱的叫法（「定时任务已完成：<名称>」，见 `scheduledPushTitle`）。
 * 被中止的一轮（用户点停止、撤回等）和桌面通知一样不推；出错照旧推「运行失败」。
 * 例外：定时轮超过运行上限被自动中止，推「定时任务失败：<名称>」（见 `scheduledRunTimeout`）。
 *
 * 宿主投影（齐5，缺省）时不在这里推：宿主 `mobile/push_watch.rs` 按提醒总线推，与纯终端同一套。
 */
import { getMobilePushKeyStatus, notifyMobile } from "../../api/mobile";
import { logger } from "../../platform/log";
import { tKb } from "../../i18n/t";
import { useChatStore } from "../../stores/chatStore";
import { lastTurnAborted } from "../desktop-notification/abortedTurns";
import { turnSummaryText } from "../desktop-notification/turnSummaryText";
import { lastTurnTitleKey } from "../desktop-notification/turnSummaryTitle";
import { usePendingQuestionsStore } from "../issues/questions/pendingQuestionsStore";
import { segmentsOf } from "./bridgeView";
import { isPushableDecision } from "./bridgeDecisions";
import { NEED_DECISION, needsOf } from "./snapshot";
import { PUSH_KIND } from "./pushKind";
import { hostProjection } from "./projectionSource";
import { scheduledPushTitle } from "./scheduledPushTitle";
import {
  keepScheduledRunTimeout,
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
  needs: Set<string>;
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
  needs: new Set(),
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

/** 与上次相比新出现的待处理项、刚停下的对话。 */
export function collectNotices(): Notice[] {
  const chat = useChatStore.getState();
  const notices: Notice[] = [];
  const needs = new Set<string>();
  const running = new Set<string>();
  for (const thread of chat.threads) {
    const label = thread.title || tKb("channel.mobile.notify.untitled");
    const segments = segmentsOf(thread.id);
    for (const need of needsOf(thread, segments)) {
      needs.add(need.id);
      if (state.primed && !state.needs.has(need.id)) {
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
      running.add(thread.id);
      keepScheduledRunTimeout(thread.id, streaming.streamId);
      continue;
    }
    // 停下就取走超时记号，不留到下一轮。
    const timedOutTitle = takeScheduledRunTimeoutTitle(thread.id);
    if (!state.primed || !state.running.has(thread.id)) continue;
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
  state.needs = needs;
  state.running = running;
  state.primed = true;
  notices.push(...decisionNotices());
  return notices;
}

/** 新出现的待确定项按提问类推送；agent_card 镜像由原提问卡推过，不重复。 */
function decisionNotices(): Notice[] {
  const store = usePendingQuestionsStore.getState();
  if (!store.loaded) {
    state.decisionsPrimed = false;
    state.decisions.clear();
    return [];
  }
  const notices: Notice[] = [];
  const decisions = new Set<string>();
  for (const item of store.items) {
    const needId = `${NEED_DECISION}${item.question.id}`;
    decisions.add(needId);
    if (!state.decisionsPrimed || state.decisions.has(needId) || !isPushableDecision(item)) {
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
  const notices = collectNotices();
  // 宿主投影时系统通知由宿主 push_watch 按提醒总线推；这里照旧维护基线，切回 `ts` 时不补推旧项。
  if (!state.armed || hostProjection()) return;
  for (const notice of notices) {
    notifyMobile(
      notice.conversationId,
      notice.title,
      notice.body,
      notice.kind,
      notice.needId,
    ).catch((error) => logger.warn("[mobile] notify failed", error));
  }
}

export function scheduleNotifyCheck(): void {
  // 随检查一起开始留意超时的定时轮，`stopNotify` 时停。
  state.stopTimeoutWatch ??= watchScheduledRunTimeouts();
  if (state.timer) return;
  state.timer = setTimeout(check, CHECK_MS);
}

/** 推送密钥或 token 变了（`mobile://devices-changed`）时重读一次。 */
export async function refreshNotifyArmed(): Promise<void> {
  const status = await getMobilePushKeyStatus();
  state.armed =
    status.relay_device_ids.length > 0 || (status.configured && status.device_ids.length > 0);
}

export function stopNotify(): void {
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
  state.stopTimeoutWatch?.();
  state.stopTimeoutWatch = null;
}

/** 测试用。 */
export function resetNotifyForTest(armed = false): void {
  stopNotify();
  state.armed = armed;
  state.primed = false;
  state.needs.clear();
  state.running.clear();
  state.decisionsPrimed = false;
  state.decisions.clear();
}
