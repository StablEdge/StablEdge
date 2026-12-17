import {
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  FolderTree,
  GitBranch,
  Plus,
  RefreshCw,
} from "../../../shared/ui/icons";
import type { DemoFileTreeNode } from "../demoContent";
import { DEMO_FILE_TREE } from "../demoContent";
import { tWorkspace } from "../../../i18n/t";
import { useTranslation } from "react-i18next";
import { FilePanelSkeleton } from "../skeletons/FilePanelSkeleton";
import type { IntroDemoPhase } from "../useIntroDemoPhase";
import {
  TREE_BASE_PADDING,
  TREE_INDENT_STEP,
  TREE_SELECTED_CLASS,
} from "../../../components/Layout/projectFiles/constants";
import { FileIcon } from "../../../components/fileIcons/FileIcon";

function DemoTreeNode({ node, depth }: { node: DemoFileTreeNode; depth: number }) {
  const indent = depth * TREE_INDENT_STEP + TREE_BASE_PADDING;
  const hasChildren = Boolean(node.children?.length);
  const expanded = node.kind === "dir" && hasChildren;

  return (
    <>
      <div
        title={node.name}
        aria-selected={node.selected ?? false}
        className={`group flex w-full items-center gap-1.5 py-1 pr-2 text-body transition-colors rounded select-none ${
          node.selected
            ? TREE_SELECTED_CLASS
            : "text-sidebar hover:text-sidebar-hover hover:bg-surface-row-hover"
        }`}
        style={{ paddingLeft: indent, WebkitUserSelect: "none" }}
      >
        {node.kind === "dir" ? (
          expanded ? (
            <ChevronDown size={14} className="shrink-0" />
          ) : (
            <ChevronRight size={14} className="shrink-0" />
          )
        ) : (
          <FileIcon fileName={node.name} />
        )}
        <span className="min-w-0 flex-1 truncate text-left">{node.name}</span>
      </div>
      {expanded &&
        node.children?.map((child) => (
          <DemoTreeNode key={`${node.name}/${child.name}`} node={child} depth={depth + 1} />
        ))}
    </>
  );
}

/** 导览 Demo 文件面板：视觉对齐 `ProjectFilePanel`。 */
export function DemoFilePanel({ phase }: { phase: IntroDemoPhase }) {
  const { t } = useTranslation("usage-intro");

  return (
    <div
      data-demo
      className="pointer-events-none flex h-full w-full min-w-0 select-none flex-col overflow-hidden rounded-lg border border-line-faint bg-surface text-fg"
    >
      <div className="border-b border-line-faint shrink-0">
        <div className="flex items-center gap-1.5 px-2 py-2">
          <FolderTree size={14} className="shrink-0 text-fg-muted" />
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="min-w-0 truncate text-body font-medium text-sidebar-active">
              {t("demo.toolbarWorkspace")}
            </span>
          </div>
          <div className="flex h-8 w-8 items-center justify-center rounded-lg text-fg-muted">
            <Plus size={15} />
          </div>
          <div className="flex h-8 w-8 items-center justify-center rounded-lg text-fg-muted">
            <FolderOpen size={14} />
          </div>
          <div className="flex h-8 w-8 items-center justify-center rounded-lg text-fg-muted">
            <RefreshCw size={13} />
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto py-1 relative">
        {phase === "skeleton" ? (
          <FilePanelSkeleton />
        ) : (
          DEMO_FILE_TREE.map((node) => <DemoTreeNode key={node.name} node={node} depth={0} />)
        )}
      </div>

      <div className="shrink-0 h-8 flex items-center gap-3 border-t border-line px-2 text-body text-fg-muted">
        <div className="min-w-0 flex-1 flex items-center gap-3 overflow-hidden">
          <span className="shrink-0 flex items-center gap-1">
            <FileText size={13} />4 {tWorkspace("files.status.filesUnit")}
          </span>
          <span className="shrink-0">12.4 KB</span>
        </div>
        <span
          className="shrink-0 flex items-center gap-1"
          title={tWorkspace("files.status.gitLocalTitle")}
        >
          <GitBranch size={13} />
          main · {tWorkspace("files.status.gitLocal")} · {tWorkspace("files.status.gitClean")}
        </span>
      </div>
    </div>
  );
}
