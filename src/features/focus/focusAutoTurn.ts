/**
 * 专注轮次：盯梢报出的画面变化攒成一批，在专注对话里自动发一轮，附上变化画面的当前截图。
 *
 * - 一批：最后一次变化后静 `SETTLE_MS` 再发；一直在变就最多攒 `MAX_BATCH_MS`；同一对话两轮
 *   之间至少隔 `MIN_TURN_GAP_MS`；每小时最多 `HOUR_LIMIT` 轮，超了丢掉这批并在专注栏报错。
 * - 对话正在回答（自动轮或用户自己发的）、模式边界在转换时先攒着，结束后再发。
 * - 整块屏幕可能拍到本应用自己的界面：回答期间和刚答完 `OWN_UI_QUIET_MS` 内，显示器目标的
 *   变化不算，否则 agent 的回复本身就会触发下一轮。窗口目标不受影响。
 * - 草稿对话只在草稿正显示时发：发出即变成真实对话，与手动发送同一条路。
 * - 终端命中与画面变化攒在同一批里，附的是终端最近几行文字。agent 往终端里执行命令时
 *   自己的输出也会命中，所以回答期间和刚答完 `OWN_UI_QUIET_MS` 内的终端命中同样不算。
 * - 日志文件的新一类报错也攒进同一批，附命中那一刻的前后文。宿主对同一类只报一次，丢了就
 *   不会再报，所以回答期间的文件命中不丢，等着下一轮。
 */
import { i18n } from "../../i18n";
import { formatList } from "../../i18n/formatters";
import type { ImageAttachment } from "../../entities/chat/types";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { useFocusFileStore } from "./focusFileStore";
import { fileAlertLines, fileTurnSections } from "./focusFileTurn";
import { relayFocusAlert } from "./focusRemotePush";
import { focusThreadBusy, focusThreadOf as threadOf, sendFocusTurn } from "./focusSend";
import { useFocusStore, type FocusWatch } from "./focusStore";
import { isPortalCandidate } from "./focusTargets";
import { useFocusTerminalStore } from "./focusTerminalStore";
import { terminalTurnSections } from "./focusTerminalTurn";
import { candidateLabel } from "./useCandidateLabel";

export const SETTLE_MS = 2500;
export const MAX_BATCH_MS = 15_000;
export const MIN_TURN_GAP_MS = 10_000;
export const OWN_UI_QUIET_MS = 3000;
export const HOUR_LIMIT = 60;
const HOUR_MS = 60 * 60 * 1000;

interface Batch {
  watchIds: Set<string>;
  terminalIds: Set<string>;
  fileIds: Set<string>;
  firstAt: number;
  lastAt: number;
}

const batches = new Map<string, Batch>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** 被回答中 / 草稿不在前台挡住的批次，等挡住的条件消失再排。 */
const waiting = new Set<string>();
const firing = new Set<string>();
const lastTurnAt = new Map<string, number>();
const turnLog = new Map<string, number[]>();
const streamEndedAt = new Map<string, number>();

function blocked(key: string): boolean {
  return firing.has(key) || focusThreadBusy(key);
}

function ownUiMayHaveChanged(key: string, now: number): boolean {
  if (firing.has(key)) return true;
  const tid = threadOf(key);
  if (tid === null) return false;
  if (useChatStore.getState().streamingByThread[tid]) return true;
  return now - (streamEndedAt.get(tid) ?? 0) < OWN_UI_QUIET_MS;
}

/**
 * 本应用窗口此刻在前台、用户正在用。系统弹框选的整块屏幕拿不到本应用窗口的位置、没法打蒙版，
 * 用户在本应用里打字、翻对话都会让那块屏幕变；这时的变化不算。
 */
function ownWindowInFront(): boolean {
  return (
    typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus()
  );
}

function schedule(key: string, now: number): void {
  const batch = batches.get(key);
  if (!batch) return;
  const due = Math.max(
    Math.min(batch.lastAt + SETTLE_MS, batch.firstAt + MAX_BATCH_MS),
    (lastTurnAt.get(key) ?? 0) + MIN_TURN_GAP_MS,
  );
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => void flush(key), Math.max(0, due - now)),
  );
}

function consumeTurnBudget(key: string, now: number): boolean {
  const recent = (turnLog.get(key) ?? []).filter((at) => now - at < HOUR_MS);
  if (recent.length >= HOUR_LIMIT) {
    turnLog.set(key, recent);
    return false;
  }
  recent.push(now);
  turnLog.set(key, recent);
  return true;
}

function reportError(key: string, message: string): void {
  useFocusStore.setState((s) => ({ errorByThread: { ...s.errorByThread, [key]: message } }));
}

async function snapshot(watch: FocusWatch, threadId: string): Promise<ImageAttachment | null> {
  try {
    const record = await invokeCmd(CMD.FOCUS_SNAPSHOT, {
      target: watch.candidate.target,
      threadId,
      scopeToken: requireAccountScopeToken(),
      regions: watch.regions,
    });
    return { path: record.stored_path, name: record.stored_name, mime_type: "image/jpeg" };
  } catch (error) {
    logger.warn("focus snapshot failed:", error);
    return null;
  }
}

async function flush(key: string): Promise<void> {
  timers.delete(key);
  const batch = batches.get(key);
  if (!batch) return;
  const session = useFocusStore.getState().sessionByThread[key];
  if (!session) {
    batches.delete(key);
    return;
  }
  if (blocked(key)) {
    waiting.add(key);
    return;
  }
  batches.delete(key);
  const watches = session.watches.filter((w) => batch.watchIds.has(w.watchId) && !w.stopped);
  const terminals = (useFocusTerminalStore.getState().byThread[key]?.watches ?? []).filter(
    (w) => batch.terminalIds.has(w.watchId) && !w.stopped,
  );
  const hasFileHits = (useFocusFileStore.getState().byThread[key] ?? []).some(
    (w) => batch.fileIds.has(w.watchId) && w.pending.length > 0,
  );
  if (watches.length === 0 && terminals.length === 0 && !hasFileHits) return;
  const now = Date.now();
  if (!consumeTurnBudget(key, now)) {
    reportError(key, i18n.t("focus.auto.rateLimited", { ns: "chat", count: HOUR_LIMIT }));
    return;
  }
  lastTurnAt.set(key, now);
  firing.add(key);
  try {
    const tid = threadOf(key);
    const t = i18n.getFixedT(null, "chat");
    const [shots, terminalSections] = await Promise.all([
      Promise.all(watches.map((w) => snapshot(w, tid ?? ""))),
      terminalTurnSections(terminals, t),
    ]);
    if (!useFocusStore.getState().sessionByThread[key]) return;
    const chat = useChatStore.getState();
    const raced =
      tid === null ? chat.activeThreadId !== null : Boolean(chat.streamingByThread[tid]);
    if (raced) {
      // 截图期间用户自己发了消息或切走了草稿：这批放回去，等这次结束后再发。
      const pending = batches.get(key);
      batch.watchIds.forEach((id) => pending?.watchIds.add(id));
      batch.terminalIds.forEach((id) => pending?.terminalIds.add(id));
      batch.fileIds.forEach((id) => pending?.fileIds.add(id));
      batches.set(key, pending ?? batch);
      waiting.add(key);
      return;
    }
    const fileHits = useFocusFileStore.getState().takeHits(key, batch.fileIds);
    const screenPart =
      watches.length > 0
        ? [
            t("focus.auto.changed", {
              targets: formatList(watches.map((w) => candidateLabel(w.candidate, t))),
            }),
          ]
        : [];
    relayFocusAlert(key, terminals, fileAlertLines(fileHits, t));
    await sendFocusTurn(
      key,
      [...screenPart, ...terminalSections, ...fileTurnSections(fileHits, t)].join("\n\n"),
      shots.filter((shot): shot is ImageAttachment => shot !== null),
    );
  } catch (error) {
    logger.warn("focus auto turn failed:", error);
  } finally {
    firing.delete(key);
    if (waiting.has(key) && !blocked(key)) {
      waiting.delete(key);
      schedule(key, Date.now());
    }
  }
}

/** 盯梢报了一次变化（已由 `focusStore.handleChange` 认领到 `threadKey`）。 */
export function noteFocusChange(threadKey: string, watchId: string, now = Date.now()): void {
  const watch = useFocusStore
    .getState()
    .sessionByThread[threadKey]?.watches.find((w) => w.watchId === watchId);
  if (!watch) return;
  if (watch.candidate.kind === "display" && ownUiMayHaveChanged(threadKey, now)) return;
  if (
    watch.candidate.kind === "display" &&
    isPortalCandidate(watch.candidate) &&
    ownWindowInFront()
  ) {
    return;
  }
  addToBatch(threadKey, now).watchIds.add(watchId);
  if (!waiting.has(threadKey)) schedule(threadKey, now);
}

/** 终端命中了一次（已由 `focusTerminalStore.handleTrigger` 认领到 `threadKey`）。 */
export function noteFocusTerminalTrigger(
  threadKey: string,
  watchId: string,
  now = Date.now(),
): void {
  if (!useFocusStore.getState().sessionByThread[threadKey]) return;
  const watch = useFocusTerminalStore
    .getState()
    .byThread[threadKey]?.watches.find((w) => w.watchId === watchId);
  if (!watch || ownUiMayHaveChanged(threadKey, now)) return;
  addToBatch(threadKey, now).terminalIds.add(watchId);
  if (!waiting.has(threadKey)) schedule(threadKey, now);
}

/** 日志文件报了新一类报错（已由 `focusFileStore.handleEvent` 认领到 `threadKey`）。 */
export function noteFocusFileHit(threadKey: string, watchId: string, now = Date.now()): void {
  if (!useFocusStore.getState().sessionByThread[threadKey]) return;
  addToBatch(threadKey, now).fileIds.add(watchId);
  if (!waiting.has(threadKey)) schedule(threadKey, now);
}

function addToBatch(threadKey: string, now: number): Batch {
  const batch = batches.get(threadKey) ?? {
    watchIds: new Set<string>(),
    terminalIds: new Set<string>(),
    fileIds: new Set<string>(),
    firstAt: now,
    lastAt: now,
  };
  batch.lastAt = now;
  batches.set(threadKey, batch);
  return batch;
}

/** AppShell 挂一次：跟着对话的回答状态放行等着的批次。返回卸载函数。 */
export function installFocusAutoTurns(): () => void {
  let previous = useChatStore.getState().streamingByThread;
  const unsubscribe = useChatStore.subscribe((state) => {
    const now = Date.now();
    if (state.streamingByThread !== previous) {
      for (const tid of Object.keys(previous)) {
        if (!state.streamingByThread[tid]) streamEndedAt.set(tid, now);
      }
      previous = state.streamingByThread;
    }
    for (const key of [...waiting]) {
      if (blocked(key)) continue;
      waiting.delete(key);
      schedule(key, now);
    }
  });
  return () => {
    unsubscribe();
    timers.forEach((timer) => clearTimeout(timer));
    timers.clear();
    batches.clear();
    waiting.clear();
  };
}

/** 测试用：清掉所有批次与计数。 */
export function resetFocusAutoTurns(): void {
  timers.forEach((timer) => clearTimeout(timer));
  for (const map of [timers, batches, lastTurnAt, turnLog, streamEndedAt]) map.clear();
  waiting.clear();
  firing.clear();
}
