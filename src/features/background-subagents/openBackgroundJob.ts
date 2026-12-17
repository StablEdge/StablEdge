/**
 * 后台任务条里点一行：子代理在对话区打开它的会话标签；后台终端亮起终端区并切到那个 shell。
 *
 * 终端区里关掉标签就是 kill 会话（见 `TerminalGroupView.closeShell`），没有「标签关了、会话还在」
 * 的状态，所以终端只分三种：会话还在 → 切过去；已被 kill → 打开它落盘的日志；会话列表里
 * 已经没有它（刷新过一次仍找不到）或没有日志 → 发一条提示，不改布局。
 */
import type { ChatSegment } from "../../entities/chat/types";
import type { TerminalSessionInfo, TerminalStatus } from "../../generated/commands";
import { tChat } from "../../i18n/t";
import { useChatStore } from "../../stores/chatStore";
import { openSubAgentTab } from "../../stores/subAgentTabActions";
import { useTerminalStore } from "../../stores/terminalStore";
import { openChatFile } from "../chat-peek/openFromChat";
import { useSystemReminderStore } from "../system-reminders";
import { focusTerminalSession } from "../terminal-workspace/terminalSessionFocus";
import { findWorker } from "./backgroundSubagentEvents";

/** 被 kill 的会话：终端区不再给它画标签，只剩日志可看。 */
const TERMINAL_STATUS_KILLED: TerminalStatus = "killed";
/** 找不到终端时的提示：同一个 shell 只留一条，几秒后自动消失。 */
export const TERMINAL_GONE_REMINDER_ID_PREFIX = "background-terminal-gone:";
export const TERMINAL_GONE_REMINDER_MS = 6000;

const NO_SEGMENTS: ChatSegment[] = [];

/**
 * 找派出这个子代理的卡片。页加载后父对话的段只留在分页投影里（`segmentsByThread` 被清掉），
 * 只查前者会丢掉 `instanceThreadId`，打开的就成了一个空的隐藏线程。
 */
function workerOfThread(threadId: string, workerId: string) {
  const state = useChatStore.getState();
  return (
    findWorker(state.segmentsByThread[threadId] ?? NO_SEGMENTS, workerId) ??
    findWorker(state.renderPagesByThread?.[threadId]?.segments ?? NO_SEGMENTS, workerId)
  );
}

export function openBackgroundSubagent(threadId: string, workerId: string, title: string): void {
  openSubAgentTab(workerId, title, workerOfThread(threadId, workerId));
}

function findSession(shellId: string): TerminalSessionInfo | undefined {
  return useTerminalStore.getState().sessions.find((session) => session.shell_id === shellId);
}

function notifyTerminalGone(shellId: string, title: string): void {
  useSystemReminderStore.getState().upsert({
    id: `${TERMINAL_GONE_REMINDER_ID_PREFIX}${shellId}`,
    tone: "warning",
    title: tChat("worker.bg.terminalGoneTitle", { title }),
    message: tChat("worker.bg.terminalGoneMessage"),
    autoDismissMs: TERMINAL_GONE_REMINDER_MS,
  });
}

/** 后台终端行：会话列表是 3 秒一拉的快照，刚开的 shell 可能还不在里面，先刷一次再判断。 */
export async function openBackgroundTerminal(shellId: string, title: string): Promise<void> {
  if (!shellId) {
    notifyTerminalGone(shellId, title);
    return;
  }
  let session = findSession(shellId);
  if (!session) {
    await useTerminalStore.getState().refreshList();
    session = findSession(shellId);
  }
  if (session && session.status !== TERMINAL_STATUS_KILLED) {
    focusTerminalSession(shellId);
    return;
  }
  if (session?.log_path) {
    await openChatFile(session.log_path, { direct: true });
    return;
  }
  notifyTerminalGone(shellId, title);
}
