import { GripVertical, X } from "../../../shared/ui/icons";
import { useRef, type PointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  WORKSPACE_DROP_EDGE,
  WORKSPACE_SPLIT_DIRECTION,
  type WorkspaceDropEdge,
  type WorkspaceLeafId,
  type WorkspaceRenderBranch,
  type WorkspaceRenderNode,
} from "../../../stores/workspaceLayoutTree";
import {
  clampBranchRatio,
  resolveBranchGeometry,
  type BoardScale,
  type BoardSize,
} from "./boardGeometry";
import { BoardSplitter } from "./BoardSplitter";
import {
  LAYOUT_BOARD_SPLITTER_PX,
  LAYOUT_DROP_PREVIEW_CLASS,
  LAYOUT_EDITOR_ICON_SIZE,
  LAYOUT_KIND_DOT_CLASS,
  LAYOUT_SKELETON_LINE_CLASS,
  LAYOUT_SKELETON_LINE_WIDTHS,
  LAYOUT_TILE_CLASS,
  LAYOUT_TILE_CLOSE_CLASS,
  LAYOUT_TILE_DRAGGING_CLASS,
  LAYOUT_TILE_HEADER_CLASS,
  LAYOUT_TILE_IDLE_CLASS,
  LAYOUT_TILE_LIFT_CLASS,
  PERCENT_SCALE,
} from "./constants";
import { LAYOUT_TILE_ATTR, type LayoutDragState } from "./useLayoutDrag";

/** 落点边 → 预览块在目标磁贴内的位置（中心为整块，表示互换）。 */
const DROP_PREVIEW_POSITION_CLASS: Record<WorkspaceDropEdge, string> = {
  [WORKSPACE_DROP_EDGE.LEFT]: "inset-y-0 left-0 w-1/2",
  [WORKSPACE_DROP_EDGE.RIGHT]: "inset-y-0 right-0 w-1/2",
  [WORKSPACE_DROP_EDGE.TOP]: "inset-x-0 top-0 h-1/2",
  [WORKSPACE_DROP_EDGE.BOTTOM]: "inset-x-0 bottom-0 h-1/2",
  [WORKSPACE_DROP_EDGE.CENTER]: "inset-0",
};

export interface LayoutTileBoardProps {
  root: WorkspaceRenderNode;
  /** 画布可用尺寸与「画布 → 真实工作区」换算，用来按真实最小宽高夹取比例。 */
  size: BoardSize;
  scale: BoardScale;
  drag: LayoutDragState | null;
  /** 短暂提亮的磁贴（如编辑器已显示时点了对话里的文件，提示「会在这里打开」）。 */
  flashLeafIds: ReadonlySet<WorkspaceLeafId>;
  labelOf: (leafId: WorkspaceLeafId) => string;
  canClose: (leafId: WorkspaceLeafId) => boolean;
  /** 磁贴内容区；返回 null 时画默认骨架。 */
  bodyOf: (leafId: WorkspaceLeafId) => ReactNode;
  /** 包一层磁贴（对话区要在旁边放临时编辑器预览）。 */
  wrapTile: (leafId: WorkspaceLeafId, tile: ReactNode, size: BoardSize) => ReactNode;
  onTilePointerDown: (event: PointerEvent<HTMLElement>, leafId: WorkspaceLeafId) => void;
  onClose: (leafId: WorkspaceLeafId) => void;
  onBeginResize: () => void;
  onResize: (path: readonly number[], ratio: number) => void;
}

/**
 * 布局编辑页中间的画布：按草稿树的比例摆放磁贴，磁贴之间是可拖的分隔条。
 *
 * 比例先按各块真实的最小宽高夹取（与工作区里拖分隔条同一套规则），所以画布上拖不出
 * 应用后放不下的排布。拖拽由页面级的 `useLayoutDrag` 统一处理，这里只画状态。
 */
export function LayoutTileBoard(props: LayoutTileBoardProps) {
  return (
    <div className="flex h-full w-full min-h-0 min-w-0" data-layout-tile-board>
      <BoardNode node={props.root} size={props.size} board={props} />
    </div>
  );
}

interface NodeProps {
  size: BoardSize;
  board: LayoutTileBoardProps;
}

function BoardNode({ node, size, board }: NodeProps & { node: WorkspaceRenderNode }) {
  if (node.type === "leaf") return <Tile leafId={node.leafId} size={size} board={board} />;
  return <Branch node={node} size={size} board={board} />;
}

function Branch({ node, size, board }: NodeProps & { node: WorkspaceRenderBranch }) {
  const isRow = node.direction === WORKSPACE_SPLIT_DIRECTION.ROW;
  const containerRef = useRef<HTMLDivElement>(null);
  const geometry = resolveBranchGeometry(node, size, board.scale, LAYOUT_BOARD_SPLITTER_PX);

  const ratioAt = (clientX: number, clientY: number): number | null => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const span = (isRow ? rect.width : rect.height) - LAYOUT_BOARD_SPLITTER_PX;
    if (span <= 0) return null;
    const offset =
      (isRow ? clientX - rect.left : clientY - rect.top) - LAYOUT_BOARD_SPLITTER_PX / 2;
    return clampBranchRatio(node, offset / span, span, board.scale);
  };

  const first = Math.round(geometry.ratio * PERCENT_SCALE);
  return (
    <div
      ref={containerRef}
      className={`relative flex min-h-0 min-w-0 flex-1 ${isRow ? "flex-row" : "flex-col"}`}
    >
      <div className="flex min-h-0 min-w-0" style={{ flex: `${geometry.ratio} 1 0` }}>
        <BoardNode node={node.children[0]} size={geometry.first} board={board} />
      </div>
      <BoardSplitter
        isRow={isRow}
        valueNow={first}
        ratioAt={ratioAt}
        onBegin={board.onBeginResize}
        onChange={(ratio) => board.onResize(node.path, ratio)}
        badge={(t) => t("layoutEditor.ratio", { first, second: PERCENT_SCALE - first })}
      />
      <div className="flex min-h-0 min-w-0" style={{ flex: `${1 - geometry.ratio} 1 0` }}>
        <BoardNode node={node.children[1]} size={geometry.second} board={board} />
      </div>
    </div>
  );
}

function Tile({ leafId, size, board }: NodeProps & { leafId: WorkspaceLeafId }) {
  const { t } = useTranslation("workspace");
  const { drag } = board;
  const label = board.labelOf(leafId);
  const dragging = drag?.source.type === "tile" && drag.source.leafId === leafId;
  const target =
    drag?.target?.type === "tile" && drag.target.leafId === leafId && !drag.target.blocked
      ? drag.target
      : null;
  const lifted = target || board.flashLeafIds.has(leafId);
  const stateClass = dragging
    ? LAYOUT_TILE_DRAGGING_CLASS
    : lifted
      ? LAYOUT_TILE_LIFT_CLASS
      : LAYOUT_TILE_IDLE_CLASS;

  const tile = (
    <div {...{ [LAYOUT_TILE_ATTR]: leafId }} className={`${LAYOUT_TILE_CLASS} ${stateClass}`}>
      {target && (
        <div
          aria-hidden="true"
          className={`${LAYOUT_DROP_PREVIEW_CLASS} ${DROP_PREVIEW_POSITION_CLASS[target.edge]}`}
        />
      )}
      <div
        className={LAYOUT_TILE_HEADER_CLASS}
        onPointerDown={(event) => board.onTilePointerDown(event, leafId)}
        title={t("layoutEditor.dragTile")}
      >
        <GripVertical size={LAYOUT_EDITOR_ICON_SIZE} className="shrink-0 text-fg-subtle" />
        <span aria-hidden="true" className={LAYOUT_KIND_DOT_CLASS} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {board.canClose(leafId) && (
          <button
            type="button"
            aria-label={t("layoutEditor.hidePane", { label })}
            title={t("layoutEditor.hidePane", { label })}
            className={LAYOUT_TILE_CLOSE_CLASS}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => board.onClose(leafId)}
          >
            <X size={LAYOUT_EDITOR_ICON_SIZE} />
          </button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-3">
        {board.bodyOf(leafId) ?? <TileSkeleton />}
      </div>
    </div>
  );

  return <div className="flex min-h-0 min-w-0 flex-1">{board.wrapTile(leafId, tile, size)}</div>;
}

export function TileSkeleton() {
  return (
    <>
      {LAYOUT_SKELETON_LINE_WIDTHS.map((width) => (
        <div
          key={width}
          aria-hidden="true"
          className={LAYOUT_SKELETON_LINE_CLASS}
          style={{ width: `${width}%` }}
        />
      ))}
    </>
  );
}
