import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, Plug, RefreshCw, Search } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { SplitterHitArea } from "../../../shared/ui/SplitterHitArea";
import { SPLITTER_BOUNDARY_AT_END, SPLITTER_PLACEMENT } from "../../../shared/ui/splitterMetrics";

import type { CompositeMemberInfo } from "../../../generated/commands";
import { useEditorStore } from "../../../stores/editorStore";
import { useGitStore } from "../../../stores/gitStore";
import { isPathInsideMember, resolveMemberForPath } from "../../../stores/compositeGitRouting";
import { useFileSearchStore } from "../../../features/file-search";
import { FileTreeProvider, useTreeDropExpandDir, useTreeRefreshSignal } from "./FileTreeContext";
import { FileTreeChildren } from "./FileTreeNode";
import { FileTreeColumnView } from "./FileTreeColumnView";
import { FileContextMenu } from "./FileContextMenu";
import { NamePromptModal } from "./NamePromptModal";
import { ConfirmModal } from "./ConfirmModal";
import { useDirChildren } from "./useDirChildren";
import { useTreeReloadState } from "./useTreeReloadState";
import { workspaceTreeCache } from "../../../features/workspace-cache";
import { useFileContextMenu } from "./useFileContextMenu";
import { useFileTreeActions } from "./useFileTreeActions";
import { useFilePanelDnd } from "./useFilePanelDnd";
import { openPath } from "./fileActions";
import { collectVisibleTreePaths, rangeSelectPaths } from "./treeSelection";
import { TransferProgressCard } from "./TransferProgressCard";
import { registerTreeMoveTarget, type TreeMoveDest } from "../../../platform/localFileDrag";
import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { compositeFileSectionHeightStorageKey } from "../../../platform/storage";
import {
  type StartCompositeTransfer,
  type StartRemoteDownload,
  useCompositeFileTransfer,
} from "./useCompositeFileTransfer";
import { handleTreeKeyDown, isDirInTree } from "./fileTreeShortcuts";
import {
  COMPOSITE_SECTION_DEFAULT_HEIGHT,
  COMPOSITE_SECTION_MIN_HEIGHT,
  fitSectionHeights,
  resizeSectionPair,
} from "./compositeColumnSizing";
type HeightMap = Record<string, number>;

function readStoredHeights(workspaceUuid: string): HeightMap {
  try {
    const parsed = JSON.parse(
      scopedLocalStorage.getItem(compositeFileSectionHeightStorageKey(workspaceUuid)) ?? "{}",
    );
    if (!parsed || typeof parsed !== "object") return {};
    return Object.entries(parsed).reduce<HeightMap>((result, [key, value]) => {
      if (typeof value === "number" && value >= COMPOSITE_SECTION_MIN_HEIGHT) {
        result[key] = value;
      }
      return result;
    }, {});
  } catch {
    return {};
  }
}

function writeStoredHeights(workspaceUuid: string, heights: HeightMap): void {
  try {
    scopedLocalStorage.setItem(
      compositeFileSectionHeightStorageKey(workspaceUuid),
      JSON.stringify(heights),
    );
  } catch {
    // 隐私模式 / 配额不足时只放弃持久化，不影响本次拖拽。
  }
}

/**
 * 联调组文件区：每个成员项目独立一个上下分区，标签标识项目与主机类型；
 * 相邻分区通过标签下方的 Grip 拖拽调高。高度按联调组持久化。
 */
export function CompositeFileSections({
  workspaceUuid,
  members,
  refreshNonce,
}: {
  workspaceUuid: string;
  members: CompositeMemberInfo[];
  refreshNonce: number;
}) {
  const { t } = useTranslation("workspace");
  const containerRef = useRef<HTMLDivElement>(null);
  const [heights, setHeights] = useState<HeightMap>(() => readStoredHeights(workspaceUuid));
  const { transfer, startTransfer, startDownload, dismissTransfer } = useCompositeFileTransfer();

  // 切换联调组后恢复该组高度；新成员按可用高度均分。
  useEffect(() => {
    setHeights(readStoredHeights(workspaceUuid));
  }, [workspaceUuid]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || members.length === 0) return;
    const memberIds = members.map((member) => member.workspace_uuid);
    const fitToContainer = () => {
      const availableHeight = container.clientHeight;
      if (availableHeight <= 0) return;
      setHeights((current) => {
        const next = fitSectionHeights(memberIds, current, availableHeight);
        const keys = Object.keys(next);
        if (
          keys.length === Object.keys(current).length &&
          keys.every((key) => current[key] === next[key])
        ) {
          return current;
        }
        return next;
      });
    };
    fitToContainer();
    // 文件工作区自身分屏、主布局拖拽或窗口尺寸变化都会触发重新拟合；
    // 不再只使用首次挂载的固定像素高度。
    const observer = new ResizeObserver(fitToContainer);
    observer.observe(container);
    return () => observer.disconnect();
  }, [members]);

  const startResize = useCallback(
    (index: number, event: React.PointerEvent) => {
      const top = members[index];
      const bottom = members[index + 1];
      if (!top || !bottom) return;
      event.preventDefault();
      event.stopPropagation();
      const startY = event.clientY;
      const topStart = heights[top.workspace_uuid] ?? COMPOSITE_SECTION_DEFAULT_HEIGHT;
      const bottomStart = heights[bottom.workspace_uuid] ?? COMPOSITE_SECTION_DEFAULT_HEIGHT;

      const move = (moveEvent: PointerEvent) => {
        const [nextTop, nextBottom] = resizeSectionPair(
          topStart,
          bottomStart,
          moveEvent.clientY - startY,
        );
        setHeights((current) => ({
          ...current,
          [top.workspace_uuid]: nextTop,
          [bottom.workspace_uuid]: nextBottom,
        }));
      };
      const end = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        setHeights((current) => {
          writeStoredHeights(workspaceUuid, current);
          return current;
        });
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end, { once: true });
    },
    [heights, members, workspaceUuid],
  );

  return (
    <div
      ref={containerRef}
      className="sd-pane-scroll relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto"
      data-testid="composite-file-sections"
    >
      {members.map((member, index) => (
        <div
          key={member.workspace_uuid}
          className="relative flex min-w-0 shrink-0 flex-col border-b border-line last:border-b-0"
          style={{
            height: heights[member.workspace_uuid] ?? COMPOSITE_SECTION_DEFAULT_HEIGHT,
            minHeight: COMPOSITE_SECTION_MIN_HEIGHT,
          }}
          data-testid={`composite-file-section-${member.workspace_uuid}`}
        >
          <MemberFileColumn
            workspaceUuid={workspaceUuid}
            member={member}
            members={members}
            refreshNonce={refreshNonce}
            startTransfer={startTransfer}
            startDownload={startDownload}
            showPaneHide={index === 0}
          />
          {index < members.length - 1 && (
            <SplitterHitArea
              role="separator"
              aria-orientation="horizontal"
              aria-label={t("files.composite.resize", { name: member.name })}
              orientation="horizontal"
              placement={SPLITTER_PLACEMENT.AFTER}
              boundary={SPLITTER_BOUNDARY_AT_END}
              className="z-20"
              onPointerDown={(event) => startResize(index, event)}
            />
          )}
        </div>
      ))}
      {transfer && <TransferProgressCard transfer={transfer} onDismiss={dismissTransfer} />}
    </div>
  );
}

function MemberFileColumn({
  workspaceUuid,
  member,
  members,
  refreshNonce,
  startTransfer,
  startDownload,
  showPaneHide,
}: {
  /** 联调组 uuid：各成员分区共用该组的文件树缓存（成员根路径互不重叠）。 */
  workspaceUuid: string;
  member: CompositeMemberInfo;
  members: CompositeMemberInfo[];
  refreshNonce: number;
  startTransfer: StartCompositeTransfer;
  startDownload: StartRemoteDownload;
  showPaneHide: boolean;
}) {
  const { t } = useTranslation("workspace");
  const treeCache = workspaceTreeCache.view(workspaceUuid);
  const { children, loading, error, load } = useDirChildren(treeCache, member.path);
  const { menu, menuRef, openMenu, closeMenu } = useFileContextMenu();
  const openSearch = useFileSearchStore((state) => state.openView);
  const activeEditorKey = useEditorStore((state) => state.activeKey);
  const { reloadVersions, requestReload, forgetPaths, expansionCommand, expandAll, collapseAll } =
    useTreeReloadState(treeCache, member.path);
  const listRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const selectionAnchorRef = useRef<string | null>(null);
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
      setSelectedPaths((current) => {
        if (options?.additive) {
          return current.includes(path)
            ? current.filter((selected) => selected !== path)
            : [...current, path];
        }
        return [path];
      });
      selectionAnchorRef.current = path;
    },
    [],
  );
  const remote = member.kind === "ssh";
  const { clipboard, handlers, prompt, confirm, requestMove, closePrompt, closeConfirm } =
    useFileTreeActions({
      rootPath: member.path,
      requestReload,
      forgetPaths,
      onExpandAll: expandAll,
      onCollapseAll: collapseAll,
      remote,
      searchWorkspaceUuid: member.workspace_uuid,
      terminalMemberUuid: member.workspace_uuid,
      startDownload,
    });
  const rootReloadVersion = reloadVersions[member.path] ?? 0;
  const memberBranch = useGitStore((state) => state.snapshotForPath(member.path)?.branch ?? null);

  useEffect(() => {
    void load(member.path);
  }, [member.path, refreshNonce, rootReloadVersion, load]);

  useEffect(() => {
    if (member.kind === "ssh") return;
    void useGitStore.getState().refresh(member.path);
  }, [member.kind, member.path, refreshNonce]);

  useEffect(() => {
    if (!activeEditorKey) return;
    const owner = resolveMemberForPath(activeEditorKey, members, { includeSsh: true });
    if (owner?.workspace_uuid !== member.workspace_uuid) return;
    setSelectedPaths((current) =>
      current.length === 1 && current[0] === activeEditorKey ? current : [activeEditorKey],
    );
    selectionAnchorRef.current = activeEditorKey;
  }, [activeEditorKey, member.workspace_uuid, members]);

  const resolveDropDest = useCallback(
    (x: number, y: number): TreeMoveDest | null => {
      const list = listRef.current;
      const element = document.elementFromPoint(x, y);
      if (!list || !element || !list.contains(element)) return null;
      const folder = element.closest("[data-dir-path]");
      const destDir = folder?.getAttribute("data-dir-path");
      return destDir ? { destDir, el: folder } : { destDir: member.path, el: list };
    },
    [member.path],
  );

  const handleTreeDrop = useCallback(
    (paths: string[], destDir: string) => {
      if (paths.every((path) => isPathInsideMember(path, member))) {
        requestMove(paths, destDir);
        return;
      }
      void startTransfer(paths, destDir, () => requestReload(destDir));
    },
    [member, requestMove, requestReload, startTransfer],
  );

  useEffect(
    () =>
      registerTreeMoveTarget({
        resolveDest: resolveDropDest,
        onMove: handleTreeDrop,
      }),
    [handleTreeDrop, resolveDropDest],
  );

  const { isDragOver } = useFilePanelDnd(columnRef, member.path, requestReload, {
    remote: member.kind === "ssh",
    startTransfer,
  });
  const dropExpandDir = useTreeDropExpandDir();
  const subscribeRefresh = useTreeRefreshSignal(refreshNonce);
  const treeContext = useMemo(
    () => ({
      openMenu,
      reloadVersions,
      subscribeRefresh,
      expansionCommand,
      selectedPaths,
      selectPath,
      dropExpandDir,
      remote,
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
      remote,
      treeCache,
    ],
  );

  return (
    <FileTreeProvider value={treeContext}>
      <div
        ref={columnRef}
        onKeyDown={(event) =>
          handleTreeKeyDown(event, {
            selectedPaths,
            rootPath: member.path,
            isDir: (path) => isDirInTree(listRef.current, path),
            handlers,
            canPaste: Boolean(clipboard),
          })
        }
        className={`flex min-h-0 flex-1 flex-col ${isDragOver ? "ring-1 ring-inset ring-brand-500" : ""}`}
      >
        <FileTreeColumnView
          title={memberBranch ? `${member.name} · ${memberBranch}` : member.name}
          titleIcon={
            member.kind === "ssh" ? (
              <span title={t("files.composite.ssh")}>
                <Plug size={12} className="text-info" />
              </span>
            ) : undefined
          }
          titleTooltip={member.path}
          compactHeader
          showPaneHide={showPaneHide}
          actions={[
            {
              id: "search",
              icon: <Search size={12} />,
              label: `${t("fileSearch.open")} · ${member.name}`,
              tooltip: t("fileSearch.open"),
              onClick: () => openSearch(member.workspace_uuid),
            },
            ...(member.kind !== "ssh"
              ? [
                  {
                    id: "open-folder",
                    icon: <FolderOpen size={12} />,
                    label: `${t("files.panel.openFolder")} · ${member.name}`,
                    tooltip: t("files.panel.openFolder"),
                    onClick: () => void openPath(member.path),
                  },
                ]
              : []),
            {
              id: "refresh",
              icon: <RefreshCw size={12} />,
              label: `${t("files.panel.refresh")} · ${member.name}`,
              tooltip: t("files.panel.refresh"),
              onClick: () => void load(member.path),
            },
          ]}
          listRef={listRef}
          loading={loading && children === null}
          error={error}
          empty={Boolean(children && children.length === 0)}
          emptyLabel={t("files.panel.emptyDir")}
          tree={children ? <FileTreeChildren entries={children} depth={0} /> : null}
          onListContextMenu={(event) => openMenu(event, { kind: "empty", path: member.path })}
          contextMenu={
            menu ? (
              <FileContextMenu
                menu={menu}
                canPaste={Boolean(clipboard)}
                remote={remote}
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
            </>
          }
        />
      </div>
    </FileTreeProvider>
  );
}
