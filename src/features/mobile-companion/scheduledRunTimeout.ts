/**
 * 定时轮超过运行上限被自动中止的记号（手机推送用）。
 *
 * 超时由对话定时的看守（`thread-schedule/runWatcher`）处理：先把这次运行记为失败，再中止这条流。
 * 这一轮以 aborted 收尾，在收尾帧上和用户亲手停下的分不出来，能分的只有先后顺序：
 * - 用户停止、撤回、切模式、删对话：流先结束，看守随后才撤掉「运行中的定时轮」登记；
 * - 超时：流还在跑，看守就先撤了登记。
 *
 * 这里订阅这份登记，见到「登记撤了、同一条流还在跑」就给对话记一笔。手机推送在对话停下时取走：
 * 取到的推「定时任务失败：<名称>」，和桌面定时收件箱一致；取不到的照旧按被中止处理（不推）。
 *
 * 只存在内存里：看守是定时投递器起的，应用重开后不再看守、也就不会再超时，记号不用落盘。
 */
import { tNs } from "../../i18n/t";
import { useChatStore } from "../../stores/chatStore";
import { RUN_STATUS, SCHEDULE_RULE_I18N_NS } from "../thread-schedule/constants";
import {
  useThreadScheduleStore,
  type ActiveScheduledRun,
} from "../thread-schedule/threadScheduleStore";

interface TimedOutRun {
  /** 超时的那条流；对话接着跑了别的流时记号作废。 */
  streamId: string;
  /** 定时项的名称（运行开始时的快照）。 */
  title: string;
}

/** 对话 id → 刚超时被中止、还没取走的定时轮。 */
const timedOutByThread = new Map<string, TimedOutRun>();

type ActiveRuns = Record<string, ActiveScheduledRun>;

/** 登记里少掉的定时轮：它的流还在跑就是超时。 */
function noteEndedRuns(now: ActiveRuns, before: ActiveRuns): void {
  if (now === before) return;
  const streaming = useChatStore.getState().streamingByThread;
  for (const [threadId, run] of Object.entries(before)) {
    if (now[threadId]?.runId === run.runId) continue;
    if (streaming[threadId]?.streamId !== run.streamId) continue;
    timedOutByThread.set(threadId, { streamId: run.streamId, title: run.title });
  }
}

/** 开始留意超时的定时轮；返回停止函数。 */
export function watchScheduledRunTimeouts(): () => void {
  return useThreadScheduleStore.subscribe((state, previous) =>
    noteEndedRuns(state.activeRunByThread, previous.activeRunByThread),
  );
}

/** 对话还在跑时调用：在跑的已经不是超时的那条流（没等到检查就接着跑了下一轮），记号作废。 */
export function keepScheduledRunTimeout(threadId: string, liveStreamId: string | undefined): void {
  const timedOut = timedOutByThread.get(threadId);
  if (timedOut && timedOut.streamId !== liveStreamId) timedOutByThread.delete(threadId);
}

/** 对话停下时取走记号：刚结束的是超时被中止的定时轮就返回推送标题，否则返回 null。 */
export function takeScheduledRunTimeoutTitle(threadId: string): string | null {
  const timedOut = timedOutByThread.get(threadId);
  if (!timedOut) return null;
  timedOutByThread.delete(threadId);
  const name = timedOut.title || tNs(SCHEDULE_RULE_I18N_NS, "threadSchedule.notify.untitled");
  return tNs(SCHEDULE_RULE_I18N_NS, `threadSchedule.notify.${RUN_STATUS.FAILED}.title`, { name });
}

/** 换账号、登出时清空；测试也用。 */
export function resetScheduledRunTimeouts(): void {
  timedOutByThread.clear();
}
