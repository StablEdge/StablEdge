/**
 * 未保存修改的关闭确认（关闭标签 / 退出应用前）。
 *
 * 流程：`confirmUnsavedChanges(paths)` 把待确认的路径挂到 store，由 `OfficeUnsavedDialogHost`
 * 弹「保存 / 不保存 / 取消」；用户选完后 Promise 才 resolve。保存失败时对话框保留并显示
 * 原因，用户可以改选「不保存」或「取消」。
 *
 * 覆盖 Office 文档与内置编辑器的文本类文件（见 `unsavedFiles`）；`confirmOfficeUnsaved`
 * 只问 Office（恢复 Office 版本前用）。只检查编辑器本地脏状态；对话里的待审改动
 * （pending-edits）不在这里拦截。
 */
import { create } from "zustand";
import { logger } from "../../platform/log";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab } from "../../stores/editorTabs";
import { flushOfficeEditing } from "./flushOfficeEditing";
import { OFFICE_SAVE_CONFLICT_REASON, isOfficeSaveConflict } from "./officeSaveConflict";
import { describeOfficeSaveError, dirtyOfficePaths } from "./officeSaveService";
import { dirtyFilePaths, discardUnsavedFile, saveUnsavedFile } from "./unsavedFiles";

export const OFFICE_UNSAVED_CHOICE = {
  SAVED: "saved",
  DISCARDED: "discarded",
  CANCELLED: "cancelled",
} as const;

export type OfficeUnsavedChoice =
  (typeof OFFICE_UNSAVED_CHOICE)[keyof typeof OFFICE_UNSAVED_CHOICE];

interface PendingConfirm {
  paths: string[];
  resolve: (choice: OfficeUnsavedChoice) => void;
}

interface OfficeUnsavedGuardState {
  pending: PendingConfirm | null;
  saving: boolean;
  error: string;
  save: () => Promise<void>;
  discard: () => void;
  cancel: () => void;
}

function settle(choice: OfficeUnsavedChoice): void {
  const pending = useOfficeUnsavedGuardStore.getState().pending;
  useOfficeUnsavedGuardStore.setState({ pending: null, saving: false, error: "" });
  pending?.resolve(choice);
}

export const useOfficeUnsavedGuardStore = create<OfficeUnsavedGuardState>()((set, get) => ({
  pending: null,
  saving: false,
  error: "",
  save: async () => {
    const pending = get().pending;
    if (!pending || get().saving) return;
    set({ saving: true, error: "" });
    for (const path of pending.paths) {
      try {
        await saveUnsavedFile(path);
      } catch (err) {
        // 文件被别处改过、用户选了「载入新版本」：修改已丢弃，这个文件不再算未保存。
        if (isOfficeSaveConflict(err, OFFICE_SAVE_CONFLICT_REASON.RELOADED)) continue;
        logger.warn(`关闭前保存失败 (${path}): ${String(err)}`);
        // 已保存成功的不再算未保存；只留下失败及之后的路径。
        const rest = pending.paths.slice(pending.paths.indexOf(path));
        set({
          pending: { ...pending, paths: rest },
          saving: false,
          error: describeOfficeSaveError(err),
        });
        return;
      }
    }
    settle(OFFICE_UNSAVED_CHOICE.SAVED);
  },
  discard: () => {
    const pending = get().pending;
    if (!pending || get().saving) return;
    for (const path of pending.paths) discardUnsavedFile(path);
    settle(OFFICE_UNSAVED_CHOICE.DISCARDED);
  },
  cancel: () => {
    if (get().saving) return;
    settle(OFFICE_UNSAVED_CHOICE.CANCELLED);
  },
}));

/**
 * 对 `dirty` 征求确认。没有未保存修改时直接返回放行结果 `saved`，不弹框。
 * 已有确认框在等待时，新请求视为取消（避免两个关闭流程互相覆盖）。
 */
function requestConfirm(dirty: string[]): Promise<OfficeUnsavedChoice> {
  if (dirty.length === 0) return Promise.resolve(OFFICE_UNSAVED_CHOICE.SAVED);
  if (useOfficeUnsavedGuardStore.getState().pending) {
    return Promise.resolve(OFFICE_UNSAVED_CHOICE.CANCELLED);
  }
  return new Promise<OfficeUnsavedChoice>((resolve) => {
    useOfficeUnsavedGuardStore.setState({ pending: { paths: dirty, resolve }, error: "" });
  });
}

/** 只问 Office：`paths`（缺省为全部打开的 Office 标签）里有未保存修改的文档。 */
export async function confirmOfficeUnsaved(
  paths?: readonly string[],
): Promise<OfficeUnsavedChoice> {
  await flushOfficeEditing();
  return requestConfirm(dirtyOfficePaths(paths));
}

/** 关闭标签 / 退出应用用：`paths`（缺省为全部打开的文件标签）里所有类型的未保存文件。 */
export async function confirmUnsavedChanges(
  paths?: readonly string[],
): Promise<OfficeUnsavedChoice> {
  await flushOfficeEditing();
  return requestConfirm(dirtyFilePaths(paths));
}

/** 退出前先看一眼：把 Office 编辑中的改动记进未保存状态后，列出全部有未保存修改的文件（不弹框）。 */
export async function pendingUnsavedPaths(): Promise<string[]> {
  await flushOfficeEditing();
  return dirtyFilePaths();
}

/**
 * 关闭标签前确认：单个 ×、中键、右键「关闭 / 关闭其他 / 右侧 / 全部」都走这里。
 * 取消时什么都不关；其余情况按原顺序关闭。
 */
export async function closeEditorTabsGuarded(ids: readonly string[]): Promise<void> {
  const paths: string[] = [];
  for (const tab of useEditorStore.getState().tabs) {
    if (ids.includes(tab.id) && isFileTab(tab)) paths.push(tab.path);
  }
  const choice = await confirmUnsavedChanges(paths);
  if (choice === OFFICE_UNSAVED_CHOICE.CANCELLED) return;
  const editor = useEditorStore.getState();
  for (const id of ids) editor.closeTab(id);
}
