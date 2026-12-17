/**
 * 侧栏「导出为 Markdown」：一次性读出落库的全部段 → 渲染 → 另存为 → 写文件。
 * 读库与写文件沿用设置页「导出对话数据」的链路（`THREAD_MESSAGES_LOAD` / `FS_WRITE_TEXT`），不新增命令。
 * 对话超过约 50MB 时再改成按 `load_page` 分页读，这一版不做。
 */
import type { ChatSegment, Thread } from "../../../entities/chat/types";
import { tWorkspace } from "../../../i18n/t";
import { CMD } from "../../../platform/commands";
import { pickSaveFilePath } from "../../../platform/dialog";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { useChatStore } from "../../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import { EXPORT_I18N, MARKDOWN_EXTENSION } from "./constants";
import { markdownExportFileName } from "./exportFileName";
import { exportThreadToMarkdown } from "./exportMarkdown";

export const EXPORT_FAILED_I18N_KEY = "thread.exportMarkdownFailed";
const EXPORT_DIALOG_I18N_KEY = "thread.exportMarkdown";

function parseSegments(raw: string): ChatSegment[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("thread messages is not an array");
  return parsed as ChatSegment[];
}

function forkParentTitle(thread: Thread): string | null {
  const parentId = thread.forkedFrom?.threadId;
  if (!parentId) return null;
  const parent = useChatStore.getState().threads.find((item) => item.id === parentId);
  return parent ? resolveThreadDisplayTitle(parent.title) : "";
}

/** 返回是否写出了文件（取消另存为时为 false）；失败时弹出提示并返回 false。 */
export async function exportThreadMarkdown(thread: Thread): Promise<boolean> {
  try {
    const now = new Date();
    const title = resolveThreadDisplayTitle(thread.title);
    const path = await pickSaveFilePath({
      title: tWorkspace(EXPORT_DIALOG_I18N_KEY),
      defaultPath: markdownExportFileName(title, now, tWorkspace(EXPORT_I18N.untitled)),
      filters: [{ name: "Markdown", extensions: [MARKDOWN_EXTENSION] }],
    });
    if (!path) return false;
    const raw = await invokeCmd(CMD.THREAD_MESSAGES_LOAD, { threadId: thread.id });
    const content = exportThreadToMarkdown({
      title,
      segments: parseSegments(raw),
      now,
      t: tWorkspace,
      forkedFromTitle: forkParentTitle(thread),
      streamingTurnId: useChatStore.getState().streamingByThread[thread.id]?.turnId ?? null,
    });
    await invokeCmd(CMD.FS_WRITE_TEXT, { path, content });
    return true;
  } catch (error) {
    logger.warn("[chat-export] 导出 Markdown 失败", error);
    window.alert(
      tWorkspace(EXPORT_FAILED_I18N_KEY, {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }
}
