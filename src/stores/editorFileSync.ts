/**
 * 文件标签与磁盘一致性的两个小环节（从 `editorFileActions` 拆出，控制单文件体量）：
 * - 未保存判定：只差换行（Monaco 统一了混合换行）不算修改；
 * - 保存成功后的联动：刷新 git 状态，并通知磁盘同步让引用了该文件的预览跟着刷新。
 */
import { useGitStore } from "./gitStore";
import { sameTextIgnoringEol } from "./editorTextEol";
import { requestDiskSync } from "../features/editor/disk-sync/diskSyncBus";
import { DISK_SYNC_SOURCE } from "../features/editor/disk-sync/constants";

/** 编辑器内容相对磁盘原文是否算「未保存」（忽略换行差异）。 */
export function isDirtyContent(content: string, original: string): boolean {
  return !sameTextIgnoringEol(content, original);
}

/** 保存落盘之后：文件树 diff 徽标即时跟进；浏览器预览 / 内嵌预览按依赖刷新。 */
export function afterFileSaved(path: string): void {
  void useGitStore.getState().refreshForPath(path);
  void requestDiskSync([path], DISK_SYNC_SOURCE.SAVE);
}
