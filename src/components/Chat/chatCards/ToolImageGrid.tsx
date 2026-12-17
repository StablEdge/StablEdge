import type { MouseEvent } from "react";
import { Loader2 } from "../../../shared/ui/icons";
import { threadIdOfNode } from "../../../features/chat/composerInsert";
import { mediaDataAttrs } from "../../../features/media/menu/mediaTarget";
import type { MediaCaption } from "../../../features/media/viewer/mediaViewerTypes";
import { openImageLightbox } from "../imageLightboxStore";
import { imageFileName, TOOL_IMAGE_GRID_MAX_COLUMNS } from "./toolImages";
import { ToolImageFailedLine } from "./ToolImageFailedLine";
import {
  TOOL_IMAGE_FAILED_ALL,
  TOOL_IMAGE_FAILED_ATTR,
  TOOL_IMAGE_FAILED_SOME,
  TOOL_IMAGE_GRID_CELL_CLASS,
  TOOL_IMAGE_GRID_FRAME_CLASS,
  TOOL_IMAGE_GRID_IMG_CLASS,
  TOOL_IMAGE_LAYOUT_GRID,
  TOOL_IMAGE_LAYOUT_SINGLE,
  TOOL_IMAGE_SINGLE_FRAME_CLASS,
  TOOL_IMAGE_SINGLE_IMG_CLASS,
  TOOL_IMAGE_SINGLE_PLACEHOLDER_CLASS,
  type ToolImageLayout,
} from "./toolImageLayout";
import { useToolImageThumbs, type ToolImageThumbState } from "./useToolImageThumb";

const THUMB_BASE_CLASS =
  "group relative block cursor-zoom-in overflow-hidden rounded-lg border border-line bg-surface";

/** 单张：图片在时外框随图收缩，否则用固定占位；多张：一律 1:1 方格。 */
function thumbBoxClass(layout: ToolImageLayout, ready: boolean): string {
  if (layout === TOOL_IMAGE_LAYOUT_GRID) return TOOL_IMAGE_GRID_CELL_CLASS;
  return ready ? TOOL_IMAGE_SINGLE_FRAME_CLASS : TOOL_IMAGE_SINGLE_PLACEHOLDER_CLASS;
}

/**
 * 单张缩略图（加载中或已就绪）：来源见 `useToolImageThumbs`（先宿主缩略图，读不了再读原图）。
 * 点开进入查看器，右键走统一的媒体菜单（复制 / 另存为）。确认失败后不再占格子，
 * 改由 {@link ToolImageFailedLine} 收成一行提示。
 */
function ToolImageThumb({
  path,
  layout,
  thumb,
  onImageError,
  caption,
}: {
  path: string;
  layout: ToolImageLayout;
  thumb: ToolImageThumbState;
  onImageError: (path: string) => void;
  caption?: MediaCaption;
}) {
  const name = imageFileName(path);
  const imgClass =
    layout === TOOL_IMAGE_LAYOUT_GRID ? TOOL_IMAGE_GRID_IMG_CLASS : TOOL_IMAGE_SINGLE_IMG_CLASS;

  const open = (event: MouseEvent<HTMLButtonElement>) =>
    openImageLightbox({ path, name, threadId: threadIdOfNode(event.currentTarget), caption });

  return (
    <button
      type="button"
      {...mediaDataAttrs({ kind: "image", name, path })}
      data-testid="tool-image-thumb"
      title={path}
      onClick={open}
      data-thumb-status={thumb.status}
      className={`${THUMB_BASE_CLASS} ${thumbBoxClass(layout, thumb.status === "ready")}`}
    >
      {thumb.status === "ready" ? (
        <img
          src={thumb.src}
          alt={name}
          draggable={false}
          onError={() => onImageError(path)}
          className={`${imgClass} transition-transform group-hover:scale-[1.02]`}
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center text-fg-subtle">
          <Loader2 size={14} className="animate-spin" />
        </span>
      )}
    </button>
  );
}

function failedMarker(failed: number, total: number): string | undefined {
  if (failed === 0) return undefined;
  return failed === total ? TOOL_IMAGE_FAILED_ALL : TOOL_IMAGE_FAILED_SOME;
}

/**
 * 工具产出 / 引用的图片。单张按原图比例完整显示（见 `toolImageLayout`）；
 * 多张排成 1:1 方格，每行最多 {@link TOOL_IMAGE_GRID_MAX_COLUMNS} 张，不足一行按实际张数分列。
 *
 * 加载中照常占位（避免跳动）；确认失败的图不占格子，在下方合成一行提示。版式按剩下的张数算：
 * 只剩一张就按单张显示，全部失败只剩那一行。`reloadKey` 变了（如工具状态）只重读失败的图。
 * `caption`：生图结果的提示词与模型，点开时带进查看器。
 */
export function ToolImageGrid({
  paths,
  reloadKey,
  caption,
}: {
  paths: string[];
  reloadKey?: unknown;
  caption?: MediaCaption;
}) {
  const { thumbOf, markFailed } = useToolImageThumbs(paths, reloadKey);
  if (paths.length === 0) return null;

  const failed = paths.filter((path) => thumbOf(path).status === "failed");
  const shown = paths.filter((path) => thumbOf(path).status !== "failed");
  const layout = shown.length === 1 ? TOOL_IMAGE_LAYOUT_SINGLE : TOOL_IMAGE_LAYOUT_GRID;
  const columns = Math.min(shown.length, TOOL_IMAGE_GRID_MAX_COLUMNS);
  const failedAttr = { [TOOL_IMAGE_FAILED_ATTR]: failedMarker(failed.length, paths.length) };

  return (
    <div data-testid="tool-image-set" {...failedAttr} className="flex flex-col gap-1.5">
      {shown.length > 0 && (
        <div
          data-testid="tool-image-grid"
          data-layout={layout}
          className={
            layout === TOOL_IMAGE_LAYOUT_SINGLE
              ? TOOL_IMAGE_SINGLE_FRAME_CLASS
              : `grid gap-1.5 ${TOOL_IMAGE_GRID_FRAME_CLASS}`
          }
          style={
            layout === TOOL_IMAGE_LAYOUT_GRID
              ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }
              : undefined
          }
        >
          {shown.map((path) => (
            <ToolImageThumb
              key={path}
              path={path}
              layout={layout}
              thumb={thumbOf(path)}
              onImageError={markFailed}
              caption={caption}
            />
          ))}
        </div>
      )}
      <ToolImageFailedLine paths={failed} />
    </div>
  );
}
