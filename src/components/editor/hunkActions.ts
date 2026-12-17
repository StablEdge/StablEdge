/**
 * 主编辑器内「按 hunk 保留 / 撤销」的业务编排层。
 *
 * 对照基线是当前对话首次改这个文件之前的内容（与输入框上方的改动汇总同一份），
 * 保留 / 撤销都只动这份基线或把文件写回，不向用户的 git 仓库提交。
 *
 * 分层约定（见 `docs/工程化强制性要求.md`）：
 * - `gitHunks.ts` 纯计算（applyHunk / revertHunk），不碰 store / Tauri；
 * - `monacoGitGutter.ts` 只负责 Monaco 呈现（红行 view zone + 悬浮按钮 DOM），
 *   不直接 invoke / 改 store，仅回调本层；
 * - 本层把回调落到真实副作用：保留走 `editChangesStore`，逐块撤销走
 *   `editorStore.setContent` + `save`（经 `FS_WRITE_TEXT` 写盘），前端不直写文件系统。
 */
import type { EditChange } from "../../generated/commands";
import { CommandError } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useEditChangesStore } from "../../stores/editChangesStore";
import { useEditorStore } from "../../stores/editorStore";
import { scheduleFileMutationRefresh } from "../../stores/streamHandlers/fileRefresh";
import { applyHunk, revertHunk, type DiffHunk } from "./gitHunks";

function errMsg(e: unknown): string {
  return CommandError.is(e) ? e.message : String(e);
}

/**
 * 保留单个 hunk：基线换成「基线 + 仅此 hunk」，其余 hunk 仍按新基线显示红绿。
 * 返回新基线；失败返回 null。
 */
export async function confirmHunkEdit(
  threadId: string,
  change: EditChange,
  baseline: string,
  current: string,
  hunk: DiffHunk,
): Promise<string | null> {
  try {
    const partial = applyHunk(baseline, current, hunk);
    await useEditChangesStore.getState().setBaseline(threadId, change.path, partial);
    return partial;
  } catch (e) {
    logger.error(`按 hunk 保留失败 (${change.path}): ${errMsg(e)}`);
    return null;
  }
}

/** 保留当前文件在本对话里的全部改动。 */
export async function confirmAllFileEdits(threadId: string, change: EditChange): Promise<boolean> {
  try {
    await useEditChangesStore.getState().keep(threadId, [change.path]);
    return true;
  } catch (e) {
    logger.error(`保留全部失败 (${change.path}): ${errMsg(e)}`);
    return false;
  }
}

/**
 * 撤销当前文件在本对话里的全部改动：改过的还原为基线，本对话新建的删除并关闭标签。
 */
export async function revertAllFileEdits(
  threadId: string,
  change: EditChange,
  tabPath: string,
): Promise<boolean> {
  try {
    const result = await useEditChangesStore.getState().undo(threadId, [change.path]);
    if (result.failed.length > 0) {
      logger.error(`撤销全部失败 (${change.path}): 无法写回`);
      return false;
    }
    if (change.kind === "created") useEditorStore.getState().closeTab(tabPath);
    return true;
  } catch (e) {
    logger.error(`撤销全部失败 (${change.path}): ${errMsg(e)}`);
    return false;
  }
}

/**
 * 撤销单个 hunk：把该 hunk 的当前区间换回基线行（其余 hunk 保留），结果写回
 * 编辑器并保存，实现「只还原这一块改动」。
 */
export async function revertHunkEdit(
  threadId: string,
  path: string,
  baseline: string,
  current: string,
  hunk: DiffHunk,
): Promise<void> {
  try {
    const reverted = revertHunk(baseline, current, hunk);
    const store = useEditorStore.getState();
    store.setContent(path, reverted);
    await store.save(path);
    scheduleFileMutationRefresh(path);
    useEditChangesStore.getState().scheduleRefresh(threadId);
  } catch (e) {
    logger.error(`按 hunk 撤销失败 (${path}): ${errMsg(e)}`);
  }
}
