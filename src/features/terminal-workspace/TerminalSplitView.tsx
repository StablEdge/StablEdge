import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { SPLITTER_PLACEMENT } from "../../shared/ui/splitterMetrics";
import { SplitterHitArea } from "../../shared/ui/SplitterHitArea";
import { WORKSPACE_SPLIT_DIRECTION } from "../../stores/workspaceLayoutTree";
import { TerminalGroupView } from "./TerminalGroupView";
import { useTerminalSplitStore } from "./terminalSplitStore";
import type { TerminalSplitNode, TerminalSplitPath } from "./terminalSplitTree";

type OpenHistory = (shellId: string) => void;

/** 终端区：单块时铺满；拆开后外圈留白，每块是独立卡片，块间间隙即拖动条。 */
export function TerminalSplitView({ onOpenHistory }: { onOpenHistory: OpenHistory }) {
  const tree = useTerminalSplitStore((state) => state.tree);
  if (tree.kind === "group") {
    return <TerminalGroupView groupId={tree.id} split={false} onOpenHistory={onOpenHistory} />;
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 bg-surface-hover p-1.5">
      <SplitNodeView node={tree} path={[]} onOpenHistory={onOpenHistory} />
    </div>
  );
}

function SplitNodeView({
  node,
  path,
  onOpenHistory,
}: {
  node: TerminalSplitNode;
  path: TerminalSplitPath;
  onOpenHistory: OpenHistory;
}) {
  if (node.kind === "group") {
    return <TerminalGroupView groupId={node.id} split onOpenHistory={onOpenHistory} />;
  }
  return <SplitBranchView node={node} path={path} onOpenHistory={onOpenHistory} />;
}

function nodeKey(node: TerminalSplitNode): string {
  return node.kind === "group" ? node.id : `split:${nodeKey(node.first)}`;
}

function SplitBranchView({
  node,
  path,
  onOpenHistory,
}: {
  node: Extract<TerminalSplitNode, { kind: "split" }>;
  path: TerminalSplitPath;
  onOpenHistory: OpenHistory;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const setRatio = useTerminalSplitStore((state) => state.setRatio);
  const isRow = node.direction === WORKSPACE_SPLIT_DIRECTION.ROW;

  const onResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const el = containerRef.current;
    if (!el) return;
    event.preventDefault();
    const rect = el.getBoundingClientRect();
    const total = isRow ? rect.width : rect.height;
    if (total <= 0) return;
    const origin = isRow ? rect.left : rect.top;
    const onMove = (ev: PointerEvent) => {
      setRatio(path, ((isRow ? ev.clientX : ev.clientY) - origin) / total);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div
      ref={containerRef}
      className={`flex min-h-0 min-w-0 flex-1 ${isRow ? "flex-row" : "flex-col"}`}
    >
      <div className="flex min-h-0 min-w-0" style={{ flex: `${node.ratio} 1 0` }}>
        <SplitNodeView
          key={nodeKey(node.first)}
          node={node.first}
          path={[...path, 0]}
          onOpenHistory={onOpenHistory}
        />
      </div>
      {/* 块间间隙即拖动条：热区填满这条缝，不压两侧终端；拖过 xterm 画布靠公共组件捕获指针。 */}
      <SplitterHitArea
        orientation={isRow ? "vertical" : "horizontal"}
        placement={SPLITTER_PLACEMENT.GAP}
        onPointerDown={onResizeStart}
        className={`relative shrink-0 ${isRow ? "w-1.5" : "h-1.5"}`}
      />
      <div className="flex min-h-0 min-w-0" style={{ flex: `${1 - node.ratio} 1 0` }}>
        <SplitNodeView
          key={nodeKey(node.second)}
          node={node.second}
          path={[...path, 1]}
          onOpenHistory={onOpenHistory}
        />
      </div>
    </div>
  );
}
