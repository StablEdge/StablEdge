import { useCallback, useMemo, useState } from "react";
import { deliverPathsToChat } from "../../../platform/localFileDrag";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { moveConfirmMessage } from "./constants";
import { tWorkspace } from "../../../i18n/t";
import type { FileMenuHandlers } from "./FileContextMenu";
import type { MenuTarget } from "./useFileContextMenu";
import {
  baseName,
  parentDir,
  relativePath,
  copyTextToClipboard,
  copyPathToSystemClipboard,
  openPath,
  revealPath,
  copyInto,
  createFile,
  createDir,
  renameEntry,
  moveEntry,
  deleteEntry,
} from "./fileActions";
import { addPathsToNewChat, findInFolder, openTerminalAt } from "./treeIntegrations";
import {
  forgetWorkspaceFileCopy,
  rememberWorkspaceFileCopy,
} from "../../../features/chat/composer/workspaceFileClipboard";

interface PromptState {
  title: string;
  placeholder: string;
  initial: string;
  onSubmit: (name: string) => void;
}

interface ConfirmState {
  title: string;
  message: string;
  onConfirm: () => void;
  /** 确认按钮文案（默认"删除"）。 */
  confirmLabel?: string;
  /** 危险操作样式（默认 true）；移动等中性操作传 false。 */
  danger?: boolean;
}

/** 文件树内部剪贴板：复制粘贴得到副本，剪切粘贴即移动。 */
export interface TreeClipboard {
  paths: string[];
  mode: "copy" | "cut";
}

export interface FileTreeActionOptions {
  rootPath: string;
  requestReload: (dir: string) => void;
  /** 路径已不存在（删除 / 改名 / 移走）：同步丢掉文件树缓存里它的子树。 */
  forgetPaths?: (paths: string[]) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  /** SSH 远程根：系统程序打开 / 资源管理器 / 系统剪贴板不可用，改为提供下载。 */
  remote?: boolean;
  /** 「在文件夹中查找」写入哪个工作区的搜索分片。 */
  searchWorkspaceUuid: string | null;
  /** 联调组成员：终端开在该成员（本机或 SSH）而不是组根。 */
  terminalMemberUuid?: string;
  startDownload?: (paths: string[]) => Promise<void>;
}

/** 去掉路径尾部分隔符，便于"是否为子路径"比较（兼容 `\` 与 `/`）。 */
function stripTrailingSep(p: string): string {
  return p.replace(/[\\/]+$/, "");
}

/** 粘贴落点：文件粘到其所在目录，目录与空白区粘到自身。 */
export function pasteDestination(target: MenuTarget): string {
  return target.kind === "file" ? parentDir(target.path) : target.path;
}

/**
 * 过滤出"可移动到 destDir"的源路径，剔除不合常理的项：
 * - 已经在目标目录下（父目录即 destDir）；
 * - 目标就是自身；
 * - 把文件夹移动进它自己或其子孙目录。
 */
export function movableSources(paths: string[], destDir: string): string[] {
  const dest = stripTrailingSep(destDir);
  return paths.filter((src) => {
    if (!src) return false;
    const s = stripTrailingSep(src);
    if (s === dest) return false;
    if (stripTrailingSep(parentDir(src)) === dest) return false;
    const sep = s.includes("\\") ? "\\" : "/";
    if (dest === s || dest.startsWith(s + sep)) return false;
    return true;
  });
}

/**
 * 文件树操作集中处：维护剪贴板 + 命名/确认模态状态，并产出 `FileContextMenu`
 * 与快捷键共用的处理器。所有改动完成后 `requestReload(目标目录)` 触发对应节点刷新。
 */
export function useFileTreeActions({
  rootPath,
  requestReload,
  forgetPaths,
  onExpandAll,
  onCollapseAll,
  remote = false,
  searchWorkspaceUuid,
  terminalMemberUuid,
  startDownload,
}: FileTreeActionOptions) {
  const [clipboard, setClipboard] = useState<TreeClipboard | null>(null);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);

  const moveAll = useCallback(
    async (sources: string[], destDir: string) => {
      const dirsToReload = new Set<string>([destDir]);
      const moved: string[] = [];
      for (const src of sources) {
        const ok = await moveEntry(src, destDir);
        if (ok) {
          moved.push(src);
          dirsToReload.add(parentDir(src));
        }
      }
      forgetPaths?.(moved);
      dirsToReload.forEach((dir) => requestReload(dir));
    },
    [forgetPaths, requestReload],
  );

  /**
   * 拖拽移动入口：校验后弹确认框，确认才真正移动并刷新受影响目录。无合法
   * 源（全是无效/原地移动）时静默忽略，不打扰用户。
   */
  const requestMove = useCallback(
    (paths: string[], destDir: string) => {
      const sources = movableSources(paths, destDir);
      if (sources.length === 0) return;
      const destLabel =
        stripTrailingSep(destDir) === stripTrailingSep(rootPath)
          ? tWorkspace("files.menu.rootDir")
          : baseName(destDir);
      setConfirm({
        title: tWorkspace("files.menu.moveTitle"),
        message: moveConfirmMessage(baseName(sources[0]), sources.length, destLabel),
        confirmLabel: tWorkspace("files.menu.move"),
        danger: false,
        onConfirm: () => {
          setConfirm(null);
          void moveAll(sources, destDir);
        },
      });
    },
    [rootPath, moveAll],
  );

  const handlers = useMemo<FileMenuHandlers>(() => {
    const newEntryPrompt = (
      dir: string,
      title: string,
      placeholder: string,
      create: (dir: string, name: string) => Promise<boolean>,
    ) =>
      setPrompt({
        title,
        placeholder,
        initial: "",
        onSubmit: (name) => {
          setPrompt(null);
          void create(dir, name).then((ok) => ok && requestReload(dir));
        },
      });

    return {
      onNewFile: (dir) =>
        newEntryPrompt(
          dir,
          tWorkspace("files.menu.newFileTitle"),
          tWorkspace("files.menu.newFilePlaceholder"),
          createFile,
        ),
      onNewFolder: (dir) =>
        newEntryPrompt(
          dir,
          tWorkspace("files.menu.newFolderTitle"),
          tWorkspace("files.menu.newFolderPlaceholder"),
          createDir,
        ),
      onOpenInTerminal: (dir) =>
        void openTerminalAt({ dir, rootPath, remote, memberWorkspaceUuid: terminalMemberUuid }),
      onAddToChat: (paths) => void deliverPathsToChat(paths),
      onAddToNewChat: (paths) => addPathsToNewChat(paths),
      onFindInFolder: (dir) => findInFolder({ dir, rootPath, workspaceUuid: searchWorkspaceUuid }),
      onOpen: (path) => void openPath(path),
      onOpenInEditor: (editorId, path) => {
        void invokeCmd(CMD.FS_OPEN_IN_EXTERNAL_EDITOR, { editorId, path, line: null }).catch(
          (error: unknown) => logger.warn("open in external editor failed:", error),
        );
      },
      onReveal: (path) => void revealPath(path),
      onCut: (paths) => {
        setClipboard({ paths, mode: "cut" });
        void rememberWorkspaceFileCopy(paths);
      },
      onCopy: (paths) => {
        setClipboard({ paths, mode: "copy" });
        void rememberWorkspaceFileCopy(paths);
      },
      onCopyToSystemClipboard: (path) => void copyPathToSystemClipboard(path),
      onPaste: (target) => {
        if (!clipboard) return;
        const destDir = pasteDestination(target);
        if (clipboard.mode === "cut") {
          setClipboard(null);
          void moveAll(movableSources(clipboard.paths, destDir), destDir);
          return;
        }
        void (async () => {
          for (const src of clipboard.paths) await copyInto(src, destDir);
          requestReload(destDir);
        })();
      },
      onDownload: (paths) => void startDownload?.(paths),
      onCopyAbsPath: (path) => {
        forgetWorkspaceFileCopy();
        void copyTextToClipboard(path);
      },
      onCopyRelPath: (path) => {
        forgetWorkspaceFileCopy();
        void copyTextToClipboard(relativePath(rootPath, path));
      },
      onRefresh: (dir) => requestReload(dir),
      onExpandAll,
      onCollapseAll,
      onRename: (path) =>
        setPrompt({
          title: tWorkspace("files.menu.renameTitle"),
          placeholder: tWorkspace("files.menu.renamePlaceholder"),
          initial: baseName(path),
          onSubmit: (name) => {
            setPrompt(null);
            void renameEntry(path, name).then((ok) => {
              if (!ok) return;
              forgetPaths?.([path]);
              requestReload(parentDir(path));
            });
          },
        }),
      onDelete: (paths) => {
        if (paths.length === 0) return;
        const label =
          paths.length === 1
            ? `“${baseName(paths[0])}”`
            : tWorkspace("files.menu.deleteCount", { count: paths.length });
        setConfirm({
          title: tWorkspace("files.menu.deleteTitle"),
          message: `${tWorkspace("files.menu.deleteConfirmPrefix")} ${label} ${tWorkspace("files.menu.deleteConfirmSuffix")}`,
          onConfirm: () => {
            setConfirm(null);
            void (async () => {
              const dirs = new Set<string>();
              const deleted: string[] = [];
              for (const path of paths) {
                if (!(await deleteEntry(path))) continue;
                deleted.push(path);
                dirs.add(parentDir(path));
              }
              forgetPaths?.(deleted);
              dirs.forEach((dir) => requestReload(dir));
            })();
          },
        });
      },
    };
  }, [
    clipboard,
    forgetPaths,
    moveAll,
    onCollapseAll,
    onExpandAll,
    remote,
    rootPath,
    requestReload,
    searchWorkspaceUuid,
    startDownload,
    terminalMemberUuid,
  ]);

  return {
    clipboard,
    handlers,
    prompt,
    confirm,
    requestMove,
    closePrompt: () => setPrompt(null),
    closeConfirm: () => setConfirm(null),
  };
}
