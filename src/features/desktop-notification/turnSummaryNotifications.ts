import {
  retractDesktopNotification,
  sendBackgroundNotification,
  threadNotifyTarget,
} from "../../platform/notification";
import { actionRequiredOptions } from "./actionRequiredOptions";
import { maybeShowMacAlertGuide } from "./macAlertGuide";
import { noteReplyNotified, resetReplyNotifications } from "./replyNotifications";
import { COMPLETION_ARTIFACT_WINDOW_MS, TURN_SUMMARY_TAG_PREFIX } from "./turnSummaryConstants";
import {
  formatTurnSummaryCounts,
  infoOptions,
  summaryBody,
  summaryTitle,
  type TurnSummaryOptions,
} from "./turnSummaryFormat";

export { COMPLETION_ARTIFACT_WINDOW_MS, TURN_SUMMARY_TAG_PREFIX };
export { formatTurnSummaryCounts, type TurnSummaryOptions };

/**
 * 一轮对话结束时的「完成 + 产物 + 待确认」合成通知（0.4.5 §二十五 25-1）。
 *
 * 一轮里产物一件件入库、方案确认在流尾才出现，过去它们各弹一条，用户切回来时通知中心堆了一摞。
 * 现在按对话累计：产物只记 id（去重后计数），本轮结束时才出现、等用户处理的卡片（方案确认）
 * 先挂起；流正常结束时合成**一条**——有待确认就升级为常驻提醒（tag `turn:<turnKey>`，
 * 待确认全部处理后撤回），没有就是普通信息通知。流出错 / 被中止时不报产物数，
 * 挂起的确认提醒按原样各自补弹，不能丢。
 *
 * 正常 done 之后不立刻发：先开 {@link COMPLETION_ARTIFACT_WINDOW_MS} 的窗口收晚到的产物（宿主落库后才推
 * `file_output`，常比 done 晚几百毫秒），窗口结束只发一条。等后台空闲（`deferTurnCompletion`）期间到的产物
 * 同样计入。合成通知已发、窗口已过且对话不在跑时才到的产物退回单发（按产物 id 去重），不静默丢掉。
 *
 * 状态只在内存里、按窗口各一份；多窗口重复合成由宿主按 `dedupeKey` 只弹一次。
 *
 * 标题分「已回复 / 等你确认 / 任务完成」三种，规则见 `turnSummaryTitle.ts`；
 * 文案与英文兜底见 `turnSummaryText.ts`，标题、正文与计数的拼法见 `turnSummaryFormat.ts`。
 */

const DEDUPE_STREAM_DONE = "stream-done:";

/** 挂起的待确认事项：补弹时原样发出，合成时只计数并取第一项的锚点。 */
export interface HeldConfirmation {
  tag: string;
  title: string;
  body: string;
  /** 与单独发送时一致的去重键。 */
  dedupeKey: string;
  /** 点击后滚到的锚点（方案卡为 `plan:<plan_id>`）。 */
  anchorId?: string;
}

interface ThreadTurnState {
  artifactIds: Set<string>;
  held: Map<string, HeldConfirmation>;
}

interface SentSummary {
  threadId: string;
  pendingTags: Set<string>;
}

const byThread = new Map<string, ThreadTurnState>();
/** 已发出、仍有待确认事项的合成通知：summary tag → 归属对话与剩余卡片 tag。 */
const sentSummaries = new Map<string, SentSummary>();
/** 卡片 tag → 它被并入的 summary tag。 */
const summaryOfPending = new Map<string, string>();
/** done 已到、合成通知正等后台空闲的对话：这期间到的产物照常计入。 */
const awaitingThreads = new Set<string>();

interface OpenWindow {
  timer: ReturnType<typeof setTimeout>;
  turnKey: string;
  options: TurnSummaryOptions;
}

/** 正在收晚到产物的窗口（每个对话至多一个）。 */
const openWindows = new Map<string, OpenWindow>();

function closeWindow(threadId: string): void {
  const open = openWindows.get(threadId);
  if (open) clearTimeout(open.timer);
  openWindows.delete(threadId);
}

function stateOf(threadId: string): ThreadTurnState {
  let state = byThread.get(threadId);
  if (!state) {
    state = { artifactIds: new Set(), held: new Map() };
    byThread.set(threadId, state);
  }
  return state;
}

/** 产物到达时的上下文：对话此刻是否在跑，以及不并入合成通知时的单发。 */
export interface ArtifactArrival {
  threadRunning: boolean;
  notifyAlone: () => void;
}

/** 对话是否还在为本轮合成通知收集产物：在跑、等后台空闲，或晚到窗口未结束。 */
function isCollecting(threadId: string, threadRunning: boolean): boolean {
  return threadRunning || awaitingThreads.has(threadId) || openWindows.has(threadId);
}

/**
 * 一件产物入库（已按产物 id 去重）：轮内只计数，不单独弹通知；合成通知已发、窗口已过且对话不在跑时
 * 退回 `arrival.notifyAlone` 单发。不给 `arrival` 时一律按轮内计数。
 */
export function noteTurnArtifact(
  threadId: string,
  artifactId: string,
  arrival?: ArtifactArrival,
): void {
  if (!artifactId) return;
  if (!threadId || (arrival && !isCollecting(threadId, arrival.threadRunning))) {
    arrival?.notifyAlone();
    return;
  }
  stateOf(threadId).artifactIds.add(artifactId);
}

/** 一轮正常 done、合成通知要等后台空闲才发：这期间到的产物继续计入本轮。 */
export function awaitTurnSummary(threadId: string): void {
  if (threadId) awaitingThreads.add(threadId);
}

/** 流尾出现的待确认卡片：先挂起，等本轮结束统一决定并入合成通知还是单独补弹。 */
export function holdPendingConfirmation(threadId: string, held: HeldConfirmation): void {
  stateOf(threadId).held.set(held.tag, held);
}

export function hasHeldConfirmations(threadId: string): boolean {
  return (byThread.get(threadId)?.held.size ?? 0) > 0;
}

function sendHeld(threadId: string, held: HeldConfirmation): void {
  sendBackgroundNotification(
    held.title,
    held.body,
    threadId ? threadNotifyTarget(threadId, held.anchorId) : undefined,
    { ...actionRequiredOptions(held.tag), dedupeKey: held.dedupeKey },
  );
  maybeShowMacAlertGuide();
}

/** 流出错 / 被中止：不报产物数；挂起的确认提醒各自按原 tag 补弹。 */
export function settleInterruptedTurn(threadId: string): void {
  awaitingThreads.delete(threadId);
  closeWindow(threadId);
  const state = byThread.get(threadId);
  if (!state) return;
  byThread.delete(threadId);
  for (const held of state.held.values()) sendHeld(threadId, held);
}

/** 本轮被撤回：卡片已不在，挂起项与计数一并丢弃。 */
export function discardTurnSummary(threadId: string): void {
  awaitingThreads.delete(threadId);
  closeWindow(threadId);
  byThread.delete(threadId);
}

/**
 * 本轮正常结束：取走累计的产物与挂起的确认，合成一条通知。
 * 返回是否发出（专注模式「无需处理」且没有待确认时不打扰）。
 */
export function publishTurnSummary(
  threadId: string,
  turnKey: string,
  options: TurnSummaryOptions = {},
): boolean {
  const state = byThread.get(threadId);
  byThread.delete(threadId);
  const pending = [...(state?.held.values() ?? [])];
  const counts = formatTurnSummaryCounts(state?.artifactIds.size ?? 0, pending.length);
  const { lead } = options;
  if (lead && !lead.text && pending.length === 0) return false;
  const summaryTag = `${TURN_SUMMARY_TAG_PREFIX}${turnKey}`;
  const anchorId = pending.length > 0 ? pending[0].anchorId : options.anchorId;
  sendBackgroundNotification(
    summaryTitle(options, pending.length > 0),
    summaryBody(options, counts),
    threadId ? threadNotifyTarget(threadId, anchorId) : undefined,
    {
      ...(pending.length > 0 ? actionRequiredOptions(summaryTag) : infoOptions(threadId)),
      dedupeKey: `${threadId}:${DEDUPE_STREAM_DONE}${turnKey}`,
    },
  );
  if (pending.length === 0) noteReplyNotified(threadId);
  if (pending.length > 0) {
    maybeShowMacAlertGuide();
    sentSummaries.set(summaryTag, { threadId, pendingTags: new Set(pending.map((p) => p.tag)) });
    for (const held of pending) summaryOfPending.set(held.tag, summaryTag);
  }
  return true;
}

/**
 * 本轮正常结束、合成通知到点：先开晚到产物窗口，窗口结束再 {@link publishTurnSummary}。
 * 窗口已开时（后台唤醒轮又一次 done）重新计时并改用最新的 turnKey / options，只发一条。
 */
export function scheduleTurnSummary(
  threadId: string,
  turnKey: string,
  options: TurnSummaryOptions = {},
): void {
  awaitingThreads.delete(threadId);
  closeWindow(threadId);
  const timer = setTimeout(() => {
    const open = openWindows.get(threadId);
    openWindows.delete(threadId);
    if (open) publishTurnSummary(threadId, open.turnKey, open.options);
  }, COMPLETION_ARTIFACT_WINDOW_MS);
  openWindows.set(threadId, { timer, turnKey, options });
}

/**
 * 晚到产物窗口已开时立即发出（只发一条）并清理窗口；窗口没开时什么都不做。
 * 用于上一轮正常结束、窗口未到期时新一轮就出错：先把上一轮的合成通知发出去，别被
 * {@link settleInterruptedTurn} 关窗静默丢掉。
 */
export function flushTurnSummary(threadId: string): void {
  const open = openWindows.get(threadId);
  if (!open) return;
  clearTimeout(open.timer);
  openWindows.delete(threadId);
  publishTurnSummary(threadId, open.turnKey, open.options);
}

/**
 * 卡片已在应用内处理：还挂着就移除；已并入合成通知的，等该通知名下的待确认全部处理完后撤回它。
 */
export function resolvePendingConfirmation(tag: string, threadId: string | null): void {
  if (threadId) byThread.get(threadId)?.held.delete(tag);
  const summaryTag = summaryOfPending.get(tag);
  if (!summaryTag) return;
  summaryOfPending.delete(tag);
  const summary = sentSummaries.get(summaryTag);
  if (!summary) return;
  summary.pendingTags.delete(tag);
  if (summary.pendingTags.size > 0) return;
  sentSummaries.delete(summaryTag);
  void retractDesktopNotification(
    summaryTag,
    summary.threadId ? threadNotifyTarget(summary.threadId) : undefined,
  );
}

/** 切换账号 / 测试：清空全部累计与登记。 */
export function resetTurnSummaryNotifications(): void {
  for (const open of openWindows.values()) clearTimeout(open.timer);
  openWindows.clear();
  awaitingThreads.clear();
  byThread.clear();
  sentSummaries.clear();
  summaryOfPending.clear();
  resetReplyNotifications();
}
