import { requireAccountScopeToken } from "../../../platform/accountScope";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, FolderTree as FolderTreeIcon } from "../../../shared/ui/icons";
import { FileSearchView, useFileSearchStore } from "../../../features/file-search";
import { useFollowedRoot } from "../../../features/thread-worktree/threadWorktreeStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { useChatStore } from "../../../stores/chatStore";
import { useEditorStore } from "../../../stores/editorStore";
import { useGitStore } from "../../../stores/gitStore";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { registerTreeMoveTarget, type TreeMoveDest } from "../../../platform/localFileDrag";
import {
  WORKSPACE_PANE_FILL_CLASS,
  WORKSPACE_PANE_FRAME_CLASS,
} from "../../../shared/ui/workspacePaneStyles";
import { FileTreeChildren } from "./FileTreeNode";
import { FileTreeColumnView } from "./FileTreeColumnView";
import { projectFileHeaderActions } from "./projectFileHeaderActions";
import { ProjectFileStatusBar } from "./ProjectFileStatusBar";
import { FileTreeProvider, useTreeDropExpandDir, useTreeRefreshSignal } from "./FileTreeContext";
import { FileContextMenu } from "./FileContextMenu";
import { NamePromptModal } from "./NamePromptModal";
import { ConfirmModal } from "./ConfirmModal";
import { useRootDirChildren } from "./useRootDirChildren";
import { useTreeReloadState } from "./useTreeReloadState";
import { workspaceTreeCache } from "../../../features/workspace-cache";
import { useFileContextMenu } from "./useFileContextMenu";
import { useFileTreeActions } from "./useFileTreeActions";
import { handleTreeKeyDown, isDirInTree } from "./fileTreeShortcuts";
import { useFilePanelDnd } from "./useFilePanelDnd";
import { useFocusRefresh } from "./useFocusRefresh";
import { DISK_SYNC_SOURCE, notifyDiskChanged } from "../../../features/editor/disk-sync/diskSync";
import { baseName, openPath } from "./fileActions";
import { collectVisibleTreePaths, rangeSelectPaths } from "./treeSelection";
import { TransferProgressCard } from "./TransferProgressCard";
import { useCompositeFileTransfer } from "./useCompositeFileTransfer";
import {
  OfficeVersionDialog,
  type OfficeVersionRecord,
} from "../../../features/office-version/OfficeVersionDialog";
import { OFFICE_VERSION_EXTENSIONS } from "./constants";
import { CompositeFileSections } from "./CompositeFileColumns";
import { WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_SSH } from "../workspaceSidebar/constants";

/**
 * 项目文件面板：文件工作区在布局树中所占槽位的整列文件树。
 *
 * 根目录优先取当前激活工作区，全局模式回退到 `projects_home`。支持右键菜单
 * （新建/重命名/删除/复制/粘贴/复制地址/在文件管理器打开）、系统文件拖入复制。
 * 尺寸完全由布局树决定（本组件填满槽位），面板显隐统一交给工作区顶部按钮行。
 * 子项与展开状态按工作区缓存（`features/workspace-cache`），切回时先显示缓存再后台校准。
 */
export function ProjectFilePanel() {
  const { t } = useTranslation("workspace");
  const wsLoaded = useWorkspaceStore((s) => s.state !== null);
  const activeWorkspace = useWorkspaceStore((s) => s.state?.active_workspace ?? null);
  const projectsHome = useWorkspaceStore((s) => s.state?.projects_home ?? null);
  const loadWorkspaces = useWorkspaceStore((s) => s.load);
  const fileTreeNonce = useWorkspaceStore((s) => s.fileTreeNonce);
  const fileTreeInvalidation = useWorkspaceStore((s) => s.fileTreeInvalidation);
  // 联调组：文件树按 position 渲染平级成员分区（顶层节点 = 成员名）。
  const isComposite = activeWorkspace?.kind === WORKSPACE_KIND_COMPOSITE;
  const isRemote = activeWorkspace?.kind === WORKSPACE_KIND_SSH;
  const compositeMembersByUuid = useWorkspaceStore((s) => s.compositeMembers);
  const loadCompositeMembers = useWorkspaceStore((s) => s.loadCompositeMembers);
  const members =
    isComposite && activeWorkspace ? (compositeMembersByUuid[activeWorkspace.uuid] ?? null) : null;
  useEffect(() => {
    if (isComposite && activeWorkspace && !compositeMembersByUuid[activeWorkspace.uuid]) {
      void loadCompositeMembers(activeWorkspace.uuid);
    }
  }, [isComposite, activeWorkspace, compositeMembersByUuid, loadCompositeMembers]);
  useEffect(() => {
    if (!wsLoaded) void loadWorkspaces();
  }, [wsLoaded, loadWorkspaces]);

  // 启动时恢复持久化的错误标记，使文件树红标跨重启保留。
  useEffect(() => {
    void useEditorStore.getState().loadPersistedErrors();
  }, []);
  // 当前对话在工作树里时，树跟到工作树里的同一目录。
  const rootPath = useFollowedRoot(activeWorkspace?.path ?? projectsHome);
  const workspaceUuid = activeWorkspace?.uuid ?? null;
  const searchOpen = useFileSearchStore((s) => s.open);
  const openView = useFileSearchStore((s) => s.openView);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  // 全局模式（未选择具体项目）下根目录落在应用私有目录（projects_home），属内部
  // 落盘布局，不向用户暴露真实绝对地址；仅以语义名"全局工作区"呈现。
  const isGlobal = !activeWorkspace;
  const showHeaderPath = Boolean(rootPath && !isGlobal);
  const { children, loading, error, reload } = useRootDirChildren(workspaceUuid, rootPath);
  const treeCache = isComposite ? undefined : workspaceTreeCache.view(workspaceUuid);
  const { reloadVersions, requestReload, forgetPaths, expansionCommand, expandAll, collapseAll } =
    useTreeReloadState(treeCache, rootPath, fileTreeInvalidation);
  const rootVersion = rootPath ? (reloadVersions[rootPath] ?? 0) : 0;

  // 全局刷新代次：窗口重新聚焦、以及一次 agent 运行结束（可能写入了文件）时自增，
  // 触发整棵可见树自动刷新，覆盖面板外部（agent / 资源管理器）的改动。
  const [epoch, setEpoch] = useState(0);
  const bumpEpoch = useCallback(() => setEpoch((e) => e + 1), []);
  const subscribeRefresh = useTreeRefreshSignal(epoch);
  // 外部写入文件（浏览器下载落盘等）通过 workspaceStore.fileTreeNonce 触发整树刷新。
  useEffect(() => {
    if (fileTreeNonce > 0) setEpoch((e) => e + 1);
  }, [fileTreeNonce]);
  const streamingCountRef = useRef(Object.keys(useChatStore.getState().streamingByThread).length);
  useEffect(() => {
    const unsub = useChatStore.subscribe((s) => {
      const nextStreamingCount = Object.keys(s.streamingByThread).length;
      if (nextStreamingCount < streamingCountRef.current) {
        bumpEpoch();
        // agent 可能改写了已打开的文件：编辑器标签、浏览器预览、内嵌预览按 stat 核对后重载。
        void notifyDiskChanged(null, DISK_SYNC_SOURCE.TURN_END);
      }
      streamingCountRef.current = nextStreamingCount;
    });
    return unsub;
  }, [bumpEpoch]);

  useEffect(() => {
    // 联调组多根：顶层不拉单根子项，由各成员根节点自行懒加载。
    if (!isComposite) void reload();
  }, [rootVersion, epoch, reload, isComposite]);

  // 打开项目不再自动 `git init`：非仓库项目的文件树着色与行号槽 diff 安静降级，
  // 由用户在状态栏点「启用版本管理」后才初始化（§4.6）。
  useEffect(() => {
    if (isComposite) {
      void useGitStore.getState().refresh();
      return;
    }
    if (rootPath) void useGitStore.getState().refresh(rootPath);
  }, [rootPath, rootVersion, epoch, isComposite]);

  const { menu, menuRef, openMenu, closeMenu } = useFileContextMenu();
  const { transfer, startTransfer, startDownload, dismissTransfer } = useCompositeFileTransfer();
  const { clipboard, handlers, prompt, confirm, requestMove, closePrompt, closeConfirm } =
    useFileTreeActions({
      rootPath: isComposite ? "" : (rootPath ?? ""),
      requestReload,
      forgetPaths,
      onExpandAll: expandAll,
      onCollapseAll: collapseAll,
      remote: isRemote,
      searchWorkspaceUuid: workspaceUuid,
      startDownload,
    });

  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { isDragOver } = useFilePanelDnd(panelRef, isComposite ? null : rootPath, requestReload, {
    remote: isRemote,
    startTransfer,
  });
  const dropExpandDir = useTreeDropExpandDir();
  useFocusRefresh(panelRef, bumpEpoch);

  // 文件树持久选中态：点击文件/文件夹即高亮该行（区别于悬停），支持 Ctrl/Cmd
  // 加减选与 Shift 范围选择。文件选中跟随编辑器激活标签，使切换编辑器标签时
  // 文件树同步高亮当前文件（单选替换）。
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const selectionAnchorRef = useRef<string | null>(null);
  const [officeVersionsOpen, setOfficeVersionsOpen] = useState(false);
  const [officeVersions, setOfficeVersions] = useState<OfficeVersionRecord[]>([]);
  const [officeVersionError, setOfficeVersionError] = useState("");
  const activeKey = useEditorStore((s) => s.activeKey);
  useEffect(() => {
    if (activeKey) {
      setSelectedPaths([activeKey]);
      selectionAnchorRef.current = activeKey;
    }
  }, [activeKey]);
  const selectPath = useCallback(
    (path: string, options?: { additive?: boolean; range?: boolean }) => {
      if (options?.range) {
        const { paths, nextAnchor } = rangeSelectPaths(
          collectVisibleTreePaths(listRef.current),
          selectionAnchorRef.current,
          path,
        );
        selectionAnchorRef.current = nextAnchor;
        setSelectedPaths(paths);
        return;
      }
      setSelectedPaths((prev) => {
        if (options?.additive) {
          return prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path];
        }
        return [path];
      });
      selectionAnchorRef.current = path;
    },
    [],
  );
  const selectedOfficePath =
    selectedPaths.length === 1 && isOfficeVersionPath(selectedPaths[0]) ? selectedPaths[0] : "";

  const loadOfficeVersions = useCallback(async () => {
    if (!selectedOfficePath || !activeThreadId) return;
    setOfficeVersionError("");
    try {
      const next = await invokeCmd(CMD.OFFICE_VERSION_LIST, {
        path: selectedOfficePath,
        threadId: activeThreadId,
      });
      setOfficeVersions(next as OfficeVersionRecord[]);
      setOfficeVersionsOpen(true);
    } catch (e) {
      setOfficeVersionError(`${t("files.panel.officeVersionLoadFailed")}: ${String(e)}`);
      setOfficeVersionsOpen(true);
    }
  }, [activeThreadId, selectedOfficePath, t]);

  const restoreOfficeVersion = useCallback(
    async (versionId: string) => {
      if (!selectedOfficePath || !activeThreadId) return;
      await invokeCmd(CMD.OFFICE_VERSION_RESTORE, {
        path: selectedOfficePath,
        threadId: activeThreadId,
        versionId,
        scopeToken: requireAccountScopeToken(),
      });
      setOfficeVersionsOpen(false);
      bumpEpoch();
      void useEditorStore.getState().reloadOpenFromDisk();
    },
    [activeThreadId, selectedOfficePath, bumpEpoch],
  );

  // 拖拽移动落点解析：命中文件夹行 → 移入该目录；面板内其它处 → 移到根目录
  // （即"拖出当前文件夹"）；不在面板内返回 null（交给聊天等其它落点）。
  const resolveMoveDest = useCallback(
    (x: number, y: number): TreeMoveDest | null => {
      if (!rootPath || isComposite) return null;
      const el = document.elementFromPoint(x, y);
      if (!el || !panelRef.current?.contains(el)) return null;
      const folderEl = el.closest("[data-dir-path]");
      const destDir = folderEl?.getAttribute("data-dir-path");
      if (destDir) return { destDir, el: folderEl };
      return { destDir: rootPath, el: listRef.current };
    },
    [rootPath, isComposite],
  );

  // 用 ref 持最新解析/移动回调，让 drop 目标只注册一次而读到最新闭包。
  const resolveDestRef = useRef(resolveMoveDest);
  const requestMoveRef = useRef(requestMove);
  resolveDestRef.current = resolveMoveDest;
  requestMoveRef.current = requestMove;
  useEffect(
    () =>
      registerTreeMoveTarget({
        resolveDest: (x, y) => resolveDestRef.current(x, y),
        onMove: (paths, destDir) => requestMoveRef.current(paths, destDir),
      }),
    [],
  );

  const treeContext = useMemo(
    () => ({
      openMenu,
      reloadVersions,
      subscribeRefresh,
      expansionCommand,
      selectedPaths,
      selectPath,
      dropExpandDir,
      remote: isRemote,
      treeCache,
    }),
    [
      openMenu,
      reloadVersions,
      subscribeRefresh,
      expansionCommand,
      selectedPaths,
      selectPath,
      dropExpandDir,
      isRemote,
      treeCache,
    ],
  );

  return (
    <FileTreeProvider value={treeContext}>
      <div
        ref={panelRef}
        data-fs-dropzone
        data-workspace-pane-kind="file"
        onKeyDown={(event) => {
          if (isComposite || !rootPath || searchOpen) return;
          handleTreeKeyDown(event, {
            selectedPaths,
            rootPath,
            isDir: (path) => isDirInTree(listRef.current, path),
            handlers,
            canPaste: Boolean(clipboard),
          });
        }}
        className={`relative transition-colors ${WORKSPACE_PANE_FILL_CLASS} ${WORKSPACE_PANE_FRAME_CLASS} ${
          isDragOver ? "ring-1 ring-inset ring-brand-500" : ""
        }`}
      >
        {searchOpen && <FileSearchView />}

        {/* 搜索视图打开时文件树整体让位（VS Code 侧边栏视图切换语义），但保持挂载：
            展开状态、滚动位置与正在进行的目录加载都不该因为看一眼搜索就丢掉。 */}
        <div className={searchOpen ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
          {isComposite ? (
            members === null || !activeWorkspace ? (
              <div className="flex flex-1 items-center justify-center">
                <Loader2 size={16} className="animate-spin text-fg-muted" />
              </div>
            ) : (
              <CompositeFileSections
                workspaceUuid={activeWorkspace.uuid}
                members={members}
                refreshNonce={epoch + fileTreeNonce}
              />
            )
          ) : (
            <FileTreeColumnView
              title={
                !rootPath
                  ? t("files.panel.title")
                  : isGlobal
                    ? t("files.panel.globalWorkspace")
                    : baseName(rootPath)
              }
              titleIcon={<FolderTreeIcon size={14} className="text-fg-muted" />}
              titlePath={showHeaderPath ? rootPath : undefined}
              titleTooltip={rootPath ?? undefined}
              showPaneHide
              overflowLabel={t("files.panel.moreActions")}
              actions={projectFileHeaderActions({
                t,
                rootPath,
                isGlobal,
                canShowOfficeVersions: Boolean(selectedOfficePath && activeThreadId),
                onOpenSearch: () => openView(workspaceUuid),
                onOpenFolder: (path) => void openPath(path),
                onOfficeVersions: () => void loadOfficeVersions(),
                onRefresh: () => {
                  if (!rootPath) return;
                  void reload();
                  bumpEpoch();
                },
              })}
              listRef={listRef}
              loading={!rootPath || (loading && children === null)}
              error={error}
              empty={Boolean(children && children.length === 0)}
              emptyLabel={t("files.panel.emptyDir")}
              tree={
                children ? (
                  // 按工作区重挂整棵树：两个工作区有同路径条目时，节点不会带着上一个工作区的展开态。
                  <FileTreeChildren key={workspaceUuid ?? ""} entries={children} depth={0} />
                ) : null
              }
              onListContextMenu={(event) =>
                rootPath && openMenu(event, { kind: "empty", path: rootPath })
              }
              footer={<ProjectFileStatusBar rootPath={rootPath} refreshKey={rootVersion + epoch} />}
              contextMenu={
                menu ? (
                  <FileContextMenu
                    menu={menu}
                    canPaste={Boolean(clipboard)}
                    remote={isRemote}
                    selectedPaths={selectedPaths}
                    menuRef={menuRef}
                    closeMenu={closeMenu}
                    handlers={handlers}
                  />
                ) : null
              }
              modalSlots={
                <>
                  {prompt ? (
                    <NamePromptModal
                      title={prompt.title}
                      placeholder={prompt.placeholder}
                      initial={prompt.initial}
                      onConfirm={prompt.onSubmit}
                      onCancel={closePrompt}
                    />
                  ) : null}
                  {confirm ? (
                    <ConfirmModal
                      title={confirm.title}
                      message={confirm.message}
                      onConfirm={confirm.onConfirm}
                      onCancel={closeConfirm}
                      confirmLabel={confirm.confirmLabel}
                      danger={confirm.danger}
                    />
                  ) : null}
                  {officeVersionsOpen ? (
                    <OfficeVersionDialog
                      records={officeVersions}
                      error={officeVersionError}
                      title={t("files.panel.officeVersions")}
                      emptyLabel={t("files.panel.officeVersionEmpty")}
                      cancelLabel={t("files.menu.cancel")}
                      restoreLabel={t("files.panel.officeVersionRestore")}
                      onClose={() => setOfficeVersionsOpen(false)}
                      onRestore={(versionId) => void restoreOfficeVersion(versionId)}
                    />
                  ) : null}
                </>
              }
            />
          )}
        </div>
        {!isComposite && transfer ? (
          <TransferProgressCard transfer={transfer} onDismiss={dismissTransfer} />
        ) : null}
      </div>
    </FileTreeProvider>
  );
}

function isOfficeVersionPath(path: string): boolean {
  const lowered = path.toLowerCase();
  return OFFICE_VERSION_EXTENSIONS.some((ext) => lowered.endsWith(ext));
}
