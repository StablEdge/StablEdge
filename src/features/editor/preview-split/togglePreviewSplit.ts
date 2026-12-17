import { canPreview } from "../../../components/editor/constants";
import {
  FILE_VIEW_MODE,
  getFileViewMode,
  useFilePreviewModeStore,
} from "../../../stores/filePreviewModeStore";

/**
 * `Ctrl/⌘+K V`：在「源码」与「并排」之间切换。只在 Monaco 有焦点时触发，
 * 所以当前要么是源码、要么是并排（预览视图里没有 Monaco）。不可预览的文件不响应。
 *
 * @returns 是否切换了。
 */
export function togglePreviewSplit(path: string): boolean {
  if (!canPreview(path)) return false;
  const next =
    getFileViewMode(path) === FILE_VIEW_MODE.SPLIT ? FILE_VIEW_MODE.CODE : FILE_VIEW_MODE.SPLIT;
  useFilePreviewModeStore.getState().setViewMode(path, next);
  return true;
}
