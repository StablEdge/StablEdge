import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ICON_SLOT, SlotIcon } from "../../../shared/ui/icons";
import type { DirEntry } from "../../../generated/commands";
import { startLocalFileDrag } from "../../../platform/localFileDrag";
import { useDirChildren } from "./useDirChildren";
import { useFileTree } from "./FileTreeContext";
import { TREE_DIR_PATH_ATTR } from "./treeDropTarget";
import { isAncestorPath, revealTargetFor } from "./fileActions";
import { useEditorStore } from "../../../stores/editorStore";
import { useGitStore } from "../../../stores/gitStore";
import { useFileRevealStore } from "../../../stores/fileRevealStore";
import { openWith } from "../../../features/open-with/openWith";
import { logger } from "../../../platform/log";
import { FileIcon } from "../../fileIcons/FileIcon";
import { FileOpenChooser } from "./FileOpenChooser";
import { useIncrementalRender } from "../../../shared/hooks/useIncrementalRender";
import {
  TREE_INDENT_STEP,
  TREE_BASE_PADDING,
  TREE_ICON_COLUMN_WIDTH,
  TREE_STATUS_TEXT_CLASS,
  TREE_STATUS_DOT_CLASS,
  TREE_SELECTED_CLASS,
} from "./constants";
import { markerStatus, diffStatus } from "./fileTreeStatus";

interface FileTreeNodeProps {
  entry: DirEntry;
  /** 缩进层级，根目录子项为 0。 */
  depth: number;
}

/**
 * 文件树的单个节点（递归）。
 *
 * - 目录：点击切换展开；首次展开时懒加载子项；`reloadVersions` 自增时刷新。
 *   展开状态与子项记在工作区缓存里：切回工作区时记住展开的目录首帧就显示缓存，
 *   挂载后再后台校准；子节点挂载后各自校准，整体就是逐层进行。
 * - 文件：编辑器栏显示时点击在右侧富编辑器中打开；隐藏时弹出打开方式菜单。
 * - 右键：经 `useFileTree().openMenu` 弹出上下文菜单。
 *
 * 以 `memo` 包裹：父级重渲（面板状态变化、目录刷新内容未变）时，`entry` 引用不变的
 * 节点直接跳过，避免大项目整棵树跟着重算。
 */
export const FileTreeNode = memo(function FileTreeNode({ entry, depth }: FileTreeNodeProps) {
  const { t } = useTranslation("workspace");
  const {
    openMenu,
    reloadVersions,
    subscribeRefresh,
    expansionCommand,
    selectedPaths,
    selectPath,
    dropExpandDir,
    remote,
    treeCache,
  } = useFileTree();
  const [restoredExpanded] = useState(
    () => entry.is_dir && (treeCache?.isExpanded(entry.path) ?? false),
  );
  const [expanded, setExpandedState] = useState(restoredExpanded);
  const setExpanded = useCallback(
    (next: boolean) => {
      setExpandedState(next);
      treeCache?.setExpanded(entry.path, next);
    },
    [treeCache, entry.path],
  );
  const [chooserAnchor, setChooserAnchor] = useState<{ x: number; y: number } | null>(null);
  const { children, loading, error, load, reset } = useDirChildren(
    treeCache,
    restoredExpanded ? entry.path : undefined,
  );
  const selected = selectedPaths.includes(entry.path);
  // 文件按精确路径、目录按前缀向上冒泡。各 selector 返回小枚举，仅状态翻转时
  // 才触发该节点重渲染（error/warning 来自编辑器 marker，diff 来自 git）。
  const marker = useEditorStore((s) =>
    markerStatus(s.errorsByPath, s.warningsByPath, entry.path, entry.is_dir),
  );
  const diff = useGitStore((s) => {
    const snapshot = s.snapshotForPath(entry.path);
    return diffStatus(snapshot?.changedByPath ?? s.changedByPath, entry.path, entry.is_dir);
  });
  const status = marker ?? diff;
  const version = reloadVersions[entry.path] ?? 0;
  const prevVersion = useRef(version);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  // 缓存里记着展开的目录说明它是在最近一次「全部收起」之后才展开的（收起会清掉展开记录），
  // 挂载时不再套用那条旧指令。
  const prevExpansionNonce = useRef(restoredExpanded ? expansionCommand.nonce : 0);
  // 文件树定位信号（Reveal in Explorer）：只订与本节点有关的目标，无关节点不重渲。
  const revealTarget = useFileRevealStore((s) => revealTargetFor(s.target, entry.path));
  const prevRevealNonce = useRef(0);
  const nodeRef = useRef<HTMLButtonElement>(null);

  const indent = depth * TREE_INDENT_STEP + TREE_BASE_PADDING;
  const messageIndent = indent + TREE_ICON_COLUMN_WIDTH;

  // 切回工作区时记住展开的目录：已先显示缓存，这里后台校准（没有缓存则正常加载）。
  useEffect(() => {
    if (restoredExpanded) void load(entry.path);
  }, [restoredExpanded, entry.path, load]);

  // 本目录被改动（version 自增）或全局刷新：展开时立即重拉，折叠时置空待下次展开。
  // version 跳过首次挂载。
  useEffect(() => {
    if (version === prevVersion.current) return;
    prevVersion.current = version;
    if (!entry.is_dir) return;
    if (expanded) void load(entry.path);
    else reset();
  }, [version, entry.is_dir, entry.path, expanded, load, reset]);

  useEffect(() => {
    if (!entry.is_dir) return;
    return subscribeRefresh(() => {
      if (expandedRef.current) void load(entry.path);
      else reset();
    });
  }, [subscribeRefresh, entry.is_dir, entry.path, load, reset]);

  useEffect(() => {
    if (!entry.is_dir || expansionCommand.nonce === prevExpansionNonce.current) return;
    prevExpansionNonce.current = expansionCommand.nonce;
    if (expansionCommand.mode === "expand") {
      setExpanded(true);
      if (children === null) void load(entry.path);
      return;
    }
    setExpanded(false);
    reset();
  }, [children, entry.is_dir, entry.path, expansionCommand, load, reset, setExpanded]);

  // 收到定位信号（仅 nonce 跃变时执行一次）：祖先目录自动展开并懒加载子项，命中
  // 目标则滚动进视图并选中高亮。展开后子节点挂载会再次命中本逻辑，沿目录链
  // 逐级展开直至到达目标。目标本身是目录（如双击气泡里的文件夹包裹）时，
  // 它自己也展开，并和文件一样选中、滚动进视图。
  useEffect(() => {
    const nonce = revealTarget?.nonce ?? 0;
    if (nonce === prevRevealNonce.current) return;
    prevRevealNonce.current = nonce;
    if (!revealTarget) return;
    const target = revealTarget.path;
    const isTarget = entry.path === target;
    const shouldExpand = isTarget || isAncestorPath(entry.path, target);
    if (entry.is_dir && shouldExpand && !expanded) {
      setExpanded(true);
      if (children === null) void load(entry.path);
    }
    if (isTarget) {
      selectPath(entry.path);
      nodeRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [revealTarget, entry.is_dir, entry.path, expanded, children, load, selectPath, setExpanded]);

  useEffect(() => {
    if (!entry.is_dir || !dropExpandDir || dropExpandDir !== entry.path || expanded) return;
    setExpanded(true);
    if (children === null) void load(entry.path);
  }, [dropExpandDir, entry.is_dir, entry.path, expanded, children, load, setExpanded]);

  const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    // Shift 优先：按可见顺序从锚点成片选中，不展开/打开。
    if (e.shiftKey) {
      selectPath(entry.path, { range: true });
      return;
    }
    // Ctrl/Cmd 点击：仅在选中集合内切换该项，不展开/打开（多选语义）。
    if (e.ctrlKey || e.metaKey) {
      selectPath(entry.path, { additive: true });
      return;
    }
    selectPath(entry.path);
    if (entry.is_dir) {
      const next = !expanded;
      setExpanded(next);
      if (next && children === null) void load(entry.path);
      return;
    }
    // 按「打开方式」设置打开；编辑器栏隐藏时直接开标签只会开在看不见的地方，
    // 改为弹选择框（默认项排第一）。
    const anchor = { x: e.clientX, y: e.clientY };
    void openWith(
      { path: entry.path, source: "fileTree", remote },
      { onChooser: () => setChooserAnchor(anchor) },
    ).catch((err: unknown) => logger.warn("[file-tree] 打开失败", entry.path, err));
  };

  // 纯指针拖拽：Tauri WebView 拦截原生拖放，HTML5 drop 不触发，故自实现。
  // preventDefault 阻止 WebView2 把按住拖动识别为原生文本/元素拖拽而劫持指针事件；
  // 对鼠标输入不会取消后续 click，故不影响点击打开。
  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    // 拖动已选中项之一 → 整组移动；拖动未选中项 → 仅移动它（不改选中态）。
    const dragPaths =
      selectedPaths.includes(entry.path) && selectedPaths.length > 1 ? selectedPaths : [entry.path];
    startLocalFileDrag(dragPaths, e.clientX, e.clientY);
  };

  const statusLabel = status ? t(`files.tree.${status}`) : undefined;

  return (
    <div {...(entry.is_dir ? { [TREE_DIR_PATH_ATTR]: entry.path } : {})}>
      <button
        ref={nodeRef}
        onClick={onClick}
        draggable={false}
        onPointerDown={onPointerDown}
        onContextMenu={(e) =>
          openMenu(e, { kind: entry.is_dir ? "dir" : "file", path: entry.path })
        }
        title={entry.name}
        data-tree-path={entry.path}
        data-dir-path={entry.is_dir ? entry.path : undefined}
        aria-selected={selected}
        className={`group flex w-full items-center gap-1.5 py-1 pr-2 text-body transition-colors rounded select-none ${
          selected
            ? TREE_SELECTED_CLASS
            : "text-sidebar hover:text-sidebar-hover hover:bg-surface-row-hover"
        }`}
        style={{ paddingLeft: indent, WebkitUserSelect: "none" }}
      >
        {entry.is_dir ? (
          loading ? (
            <SlotIcon slot={ICON_SLOT.STATUS_RUNNING} size={14} className="shrink-0 animate-spin" />
          ) : expanded ? (
            <SlotIcon slot={ICON_SLOT.FILE_TREE_EXPANDED} size={14} className="shrink-0" />
          ) : (
            <SlotIcon slot={ICON_SLOT.FILE_TREE_COLLAPSED} size={14} className="shrink-0" />
          )
        ) : (
          <FileIcon fileName={entry.name} />
        )}
        <span
          className={`min-w-0 flex-1 truncate text-left ${status ? TREE_STATUS_TEXT_CLASS[status] : ""}`}
        >
          {entry.name}
        </span>
        {status && (
          <span
            className={`ml-1 mr-0.5 h-1.5 w-1.5 shrink-0 rounded-full ${TREE_STATUS_DOT_CLASS[status]}`}
            title={statusLabel}
            aria-label={statusLabel}
          />
        )}
      </button>
      {chooserAnchor && (
        <FileOpenChooser
          path={entry.path}
          anchor={chooserAnchor}
          remote={remote}
          onClose={() => setChooserAnchor(null)}
        />
      )}

      {entry.is_dir && expanded && (
        <div>
          {error ? (
            <p className="py-1 text-body text-danger" style={{ paddingLeft: messageIndent }}>
              {error}
            </p>
          ) : children && children.length === 0 ? (
            <p className="py-1 text-body text-fg-muted" style={{ paddingLeft: messageIndent }}>
              {t("files.panel.emptyDir")}
            </p>
          ) : children ? (
            <FileTreeChildren entries={children} depth={depth + 1} />
          ) : null}
        </div>
      )}
    </div>
  );
});

/**
 * 一层目录的子节点：分批挂载（单个目录可能有上万项）。定位信号指向尚未挂载的子项或其后代时，
 * 先把它挂出来，挂载后的节点再沿目录链继续展开。
 */
export function FileTreeChildren({ entries, depth }: { entries: DirEntry[]; depth: number }) {
  const revealPath = useFileRevealStore((s) => s.target?.path ?? null);
  const mustInclude = useMemo(
    () =>
      revealPath
        ? entries.findIndex(
            (entry) => entry.path === revealPath || isAncestorPath(entry.path, revealPath),
          )
        : -1,
    [entries, revealPath],
  );
  const { visible, hasMore, sentinelRef } = useIncrementalRender(entries, { mustInclude });
  return (
    <>
      {visible.map((entry) => (
        <FileTreeNode key={entry.path} entry={entry} depth={depth} />
      ))}
      {hasMore && <div ref={sentinelRef} aria-hidden className="h-px" />}
    </>
  );
}
