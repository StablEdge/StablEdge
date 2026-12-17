import type { WorkspaceDropEdge } from "../../stores/workspaceLayoutTree";
import { dropZoneClass } from "./paneDropZone";

interface PaneDropOverlayProps {
  /** null 表示当前不是落点，不渲染。 */
  edge: WorkspaceDropEdge | null;
}

/** 拖标签经过某块时的落点高亮；父元素需为定位容器（`relative`）。 */
export function PaneDropOverlay({ edge }: PaneDropOverlayProps) {
  if (!edge) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-30" data-pane-drop-edge={edge}>
      <div
        className={`absolute rounded-lg border-2 border-brand-500 bg-brand-500/20 transition-all ${dropZoneClass(
          edge,
        )}`}
      />
    </div>
  );
}
