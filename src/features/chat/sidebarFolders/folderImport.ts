/**
 * 旧版（0.4.7 前）localStorage 侧栏分组 → user.db 的一次性导入。
 *
 * - 旧键 `se_sidebar_folders_v1` 只读、永不删除：导入失败或回退旧版本时数据还在。
 * - 导入成功（含宿主回 0：别的窗口或设备已经导过）后写标记 `se_sidebar_folders_v1_migrated`，
 *   之后不再导入；没有旧数据也照样调一次宿主再写标记。
 * - 失败不写标记、不挡界面：记日志、给一条轻提示，下次启动再试。
 * - 账号作用域还没就绪时什么都不做（读到的不是这个账号的数据），等下次 `ensureLoaded`。
 */
import { importFolders, type FolderImportEntry } from "../../../api/sidebarFolders";
import { i18n } from "../../../i18n";
import { hasAccountScopeToken } from "../../../platform/accountScope";
import { logger } from "../../../platform/log";
import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { PERSIST_KEY } from "../../../platform/storage";
import { showUndoToast } from "../../../shared/ui/undoToastStore";

export const FOLDER_IMPORT_OUTCOME = {
  /** 已导入过或作用域未就绪：没调宿主。 */
  SKIPPED: "skipped",
  IMPORTED: "imported",
  FAILED: "failed",
} as const;
export type FolderImportOutcome =
  (typeof FOLDER_IMPORT_OUTCOME)[keyof typeof FOLDER_IMPORT_OUTCOME];

export const FOLDER_IMPORT_FAILED_TOAST_ID = "sidebar-folder-import-failed";

interface LegacyFolder {
  id?: unknown;
  name?: unknown;
  icon?: unknown;
  color?: unknown;
  pinned?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

/**
 * 把旧 persist 数据（`{state: {foldersByWorkspace, folderIdByThread}}`）展开成宿主导入项：按项目、
 * 按旧顺序，每个分组带上归在它下面的对话。认不出的结构当没有旧数据。
 */
export function legacyFolderEntries(raw: string | null): FolderImportEntry[] {
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const state = isRecord(parsed) ? parsed.state : undefined;
  if (!isRecord(state) || !isRecord(state.foldersByWorkspace)) return [];
  const byThread = isRecord(state.folderIdByThread) ? state.folderIdByThread : {};
  const entries: FolderImportEntry[] = [];
  for (const [workspaceId, folders] of Object.entries(state.foldersByWorkspace)) {
    if (!workspaceId || !Array.isArray(folders)) continue;
    for (const folder of folders as LegacyFolder[]) {
      if (!isRecord(folder) || typeof folder.id !== "string" || !folder.id) continue;
      const id = folder.id;
      entries.push({
        workspaceId,
        id,
        name: textOrNull(folder.name) || id,
        icon: textOrNull(folder.icon),
        color: textOrNull(folder.color),
        pinned: folder.pinned === true,
        threadIds: Object.entries(byThread)
          .filter(([threadId, folderId]) => threadId && folderId === id)
          .map(([threadId]) => threadId),
      });
    }
  }
  return entries;
}

/** 导入一次（见文件头）；返回这次的结果，调用方不必等它也不必处理失败。 */
export async function importLegacyFolders(): Promise<FolderImportOutcome> {
  if (!hasAccountScopeToken()) return FOLDER_IMPORT_OUTCOME.SKIPPED;
  if (scopedLocalStorage.getItem(PERSIST_KEY.SIDEBAR_FOLDERS_V1_MIGRATED) !== null) {
    return FOLDER_IMPORT_OUTCOME.SKIPPED;
  }
  const entries = legacyFolderEntries(scopedLocalStorage.getItem(PERSIST_KEY.SIDEBAR_FOLDERS_V1));
  try {
    const imported = await importFolders(entries);
    scopedLocalStorage.setItem(PERSIST_KEY.SIDEBAR_FOLDERS_V1_MIGRATED, String(Date.now()));
    logger.info(`[sidebar-folders] legacy import done: ${imported} folder(s)`);
    return FOLDER_IMPORT_OUTCOME.IMPORTED;
  } catch (error) {
    logger.warn("[sidebar-folders] legacy import failed; will retry next launch", error);
    showUndoToast({
      message: i18n.t("sidebar.folderImportFailed", { ns: "workspace" }),
      testId: FOLDER_IMPORT_FAILED_TOAST_ID,
    });
    return FOLDER_IMPORT_OUTCOME.FAILED;
  }
}
