/**
 * 项目 / 对话的归档与恢复（设计稿 project-ui §3.1，数据层契约 §2）。侧栏菜单与设置页（D）共用。
 *
 * - 有对话正在运行时拒绝归档（用户定，覆盖设计稿的「允许」）：前端先按本窗口的流状态挡一次，
 *   别的窗口刚开跑等前端看不到的情况以宿主的 `ARCHIVE_THREAD_RUNNING` 为准，提示同一句话。
 * - 成功后弹可撤销提示；撤销就是调同一条命令把 `archived` 设回 false，不另有撤销命令。
 * - 列表刷新靠宿主广播的 `*_archive_changed` 事件（数据层负责更新 store），这里不手动改 store。
 */
import { i18n } from "../../i18n";
import { captureAccountScopeToken, type AccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { emitUiEvent } from "../../platform/emit";
import { ERROR_CODE } from "../../platform/errorCodes";
import { EVENT } from "../../platform/events";
import { invokeCmd, isErrorCode } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { showUndoToast, type UndoToastAction } from "../../shared/ui/undoToastStore";
import { useChatStore } from "../../stores/chatStore";
import { useRemoteTurnStore } from "../remote-control/remoteTurnStore";
import {
  ARCHIVE_PROJECTS_SETTINGS_TAB,
  ARCHIVE_THREADS_SETTINGS_TAB,
  ARCHIVE_TOAST_MS,
} from "./constants";

export interface ArchiveProjectTarget {
  uuid: string;
  name: string;
}

export interface ArchiveThreadTarget {
  id: string;
  title: string;
}

interface ArchiveOptions {
  /** 归档提示里带不带「在设置中查看」；设置页里归档时不带。 */
  viewInSettings?: boolean;
}

interface RestoreOptions {
  /** 撤销归档时不再弹「已恢复」，免得提示一条接一条。 */
  silent?: boolean;
}

function t(key: string, options?: Record<string, unknown>): string {
  return i18n.t(key, { ns: "workspace", ...options });
}

function requireScopeToken(): AccountScopeToken {
  const token = captureAccountScopeToken();
  if (!token) throw new Error("ACCOUNT_SCOPE_TOKEN_UNAVAILABLE");
  return token;
}

/** 本窗口看得到的「正在运行」：桌面流或渠道 / 无人值守轮次。与侧栏运行点同一口径。 */
export function isThreadRunning(threadId: string): boolean {
  return Boolean(
    useChatStore.getState().streamingByThread[threadId] ||
    useRemoteTurnStore.getState().busyThreads[threadId],
  );
}

export function projectThreadIds(uuid: string): string[] {
  return useChatStore
    .getState()
    .threads.filter((thread) => thread.workspaceUuid === uuid)
    .map((thread) => thread.id);
}

function openSettings(tab: typeof ARCHIVE_PROJECTS_SETTINGS_TAB): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab }).catch((error: unknown) =>
    logger.warn("[workspace-archive] open settings failed", error),
  );
}

export function openArchivedProjectsSettings(): void {
  openSettings(ARCHIVE_PROJECTS_SETTINGS_TAB);
}

export function openArchivedThreadsSettings(): void {
  openSettings(ARCHIVE_THREADS_SETTINGS_TAB);
}

function notify(message: string, testId: string, actions?: UndoToastAction[]): void {
  showUndoToast({ message, actions, testId, durationMs: ARCHIVE_TOAST_MS });
}

function notifyRunning(count: number): void {
  notify(t("archive.runningRejected", { count }), "archive-running-toast");
}

/** 宿主拒绝或失败时的提示；返回 false 方便调用方直接 return。 */
function notifyFailure(error: unknown): false {
  if (isErrorCode(error, ERROR_CODE.ARCHIVE_THREAD_RUNNING)) {
    // details 的生成类型等 codegen 补上 runningThreadIds 之前没有这个键，这里按未知结构读。
    const ids = (error.details as { runningThreadIds?: unknown } | null | undefined)
      ?.runningThreadIds;
    notifyRunning(Array.isArray(ids) && ids.length > 0 ? ids.length : 1);
    return false;
  }
  logger.warn("[workspace-archive] command failed", error);
  notify(
    t("archive.failed", { error: error instanceof Error ? error.message : String(error) }),
    "archive-failed-toast",
  );
  return false;
}

async function setProjectArchived(uuid: string, archived: boolean): Promise<void> {
  await invokeCmd(CMD.WORKSPACE_SET_ARCHIVED, { uuid, archived, scopeToken: requireScopeToken() });
}

async function setThreadsArchived(threadIds: string[], archived: boolean): Promise<void> {
  await invokeCmd(CMD.THREAD_SET_ARCHIVED, {
    threadIds,
    archived,
    scopeToken: requireScopeToken(),
  });
}

export async function archiveProject(
  project: ArchiveProjectTarget,
  options: ArchiveOptions = {},
): Promise<boolean> {
  const running = projectThreadIds(project.uuid).filter(isThreadRunning);
  if (running.length > 0) {
    notifyRunning(running.length);
    return false;
  }
  try {
    await setProjectArchived(project.uuid, true);
  } catch (error) {
    return notifyFailure(error);
  }
  const actions: UndoToastAction[] = [
    {
      key: "undo",
      label: t("archive.undo"),
      onSelect: () => void restoreProject(project, { silent: true }),
    },
  ];
  if (options.viewInSettings !== false) {
    actions.push({
      key: "settings",
      label: t("archive.viewInSettings"),
      onSelect: openArchivedProjectsSettings,
    });
  }
  notify(t("archive.projectArchived", { name: project.name }), "archive-toast", actions);
  return true;
}

export async function restoreProject(
  project: ArchiveProjectTarget,
  options: RestoreOptions = {},
): Promise<boolean> {
  try {
    await setProjectArchived(project.uuid, false);
  } catch (error) {
    return notifyFailure(error);
  }
  if (!options.silent) {
    notify(t("archive.projectRestored", { name: project.name }), "archive-toast");
  }
  return true;
}

export async function archiveThreads(
  threads: readonly ArchiveThreadTarget[],
  options: ArchiveOptions = {},
): Promise<boolean> {
  if (threads.length === 0) return true;
  const ids = threads.map((thread) => thread.id);
  const running = ids.filter(isThreadRunning);
  if (running.length > 0) {
    notifyRunning(running.length);
    return false;
  }
  try {
    await setThreadsArchived(ids, true);
  } catch (error) {
    return notifyFailure(error);
  }
  const actions: UndoToastAction[] = [
    {
      key: "undo",
      label: t("archive.undo"),
      onSelect: () => void restoreThreads(ids, { silent: true }),
    },
  ];
  if (options.viewInSettings !== false) {
    actions.push({
      key: "settings",
      label: t("archive.viewInSettings"),
      onSelect: openArchivedThreadsSettings,
    });
  }
  const message =
    threads.length === 1
      ? t("archive.threadArchived", { title: threads[0].title })
      : t("archive.threadsArchived", { count: threads.length });
  notify(message, "archive-toast", actions);
  return true;
}

export async function restoreThreads(
  threadIds: readonly string[],
  options: RestoreOptions = {},
): Promise<boolean> {
  if (threadIds.length === 0) return true;
  try {
    await setThreadsArchived([...threadIds], false);
  } catch (error) {
    return notifyFailure(error);
  }
  if (!options.silent) {
    notify(t("archive.threadsRestored", { count: threadIds.length }), "archive-toast");
  }
  return true;
}
