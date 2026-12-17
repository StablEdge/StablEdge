/**
 * 文件树右键菜单与快捷键共用的动作回调集合。
 *
 * 叶子模块：`FileContextMenu`（原名转出）与 `fileTreeShortcuts` 都用它，
 * 放在这里断开菜单 ↔ 快捷键之间的模块循环。
 */
import type { MenuTarget } from "./useFileContextMenu";

export interface FileMenuHandlers {
  onNewFile: (dir: string) => void;
  onNewFolder: (dir: string) => void;
  onOpenInTerminal: (dir: string) => void;
  onAddToChat: (paths: string[]) => void;
  onAddToNewChat: (paths: string[]) => void;
  onFindInFolder: (dir: string) => void;
  onOpen: (path: string) => void;
  /** 在本机探测到的外部编辑器（VS Code / Cursor 等）中打开。 */
  onOpenInEditor: (editorId: string, path: string) => void;
  onReveal: (path: string) => void;
  onCut: (paths: string[]) => void;
  onCopy: (paths: string[]) => void;
  onCopyToSystemClipboard: (path: string) => void;
  onPaste: (target: MenuTarget) => void;
  onDownload: (paths: string[]) => void;
  onCopyAbsPath: (path: string) => void;
  onCopyRelPath: (path: string) => void;
  onRename: (path: string) => void;
  onDelete: (paths: string[]) => void;
  onRefresh: (dir: string) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
}
