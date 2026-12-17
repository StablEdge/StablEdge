import { useMemo } from "react";
import type { ChatPaneHiddenFlags } from "../chatPaneVisibility";
import {
  leafKindOf,
  type WorkspaceNode,
  type WorkspaceRenderNode,
} from "../../../stores/workspaceLayoutTree";
import { projectDraftLayout } from "./projectDraftLayout";
import {
  LAYOUT_PRESET_THUMB_HEIGHT_PX,
  LAYOUT_PRESET_THUMB_WIDTH_PX,
  LAYOUT_THUMB_KIND_CLASS,
} from "./constants";

/** 预设卡片上的布局缩略图：按树的比例画色块，不带文字。 */
export function LayoutThumbnail({
  root,
  hidden,
}: {
  root: WorkspaceNode;
  hidden: ChatPaneHiddenFlags;
}) {
  const visibleRoot = useMemo(() => projectDraftLayout(root, hidden), [root, hidden]);

  return (
    <div
      aria-hidden="true"
      className="flex overflow-hidden rounded-md border border-line bg-surface p-0.5"
      style={{ width: LAYOUT_PRESET_THUMB_WIDTH_PX, height: LAYOUT_PRESET_THUMB_HEIGHT_PX }}
    >
      {visibleRoot ? <ThumbNode node={visibleRoot} /> : null}
    </div>
  );
}

function ThumbNode({ node }: { node: WorkspaceRenderNode }) {
  if (node.type === "leaf") {
    const kind = leafKindOf(node.leafId);
    return (
      <div className="flex min-h-0 min-w-0 flex-1 p-px">
        <div className={`flex-1 rounded-sm ${(kind && LAYOUT_THUMB_KIND_CLASS[kind]) ?? ""}`} />
      </div>
    );
  }
  const isRow = node.direction === "row";
  return (
    <div className={`flex min-h-0 min-w-0 flex-1 ${isRow ? "flex-row" : "flex-col"}`}>
      <div className="flex min-h-0 min-w-0" style={{ flex: `0 0 ${node.ratio * 100}%` }}>
        <ThumbNode node={node.children[0]} />
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        <ThumbNode node={node.children[1]} />
      </div>
    </div>
  );
}
