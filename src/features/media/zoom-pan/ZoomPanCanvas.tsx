import type { CSSProperties, DOMAttributes, ReactNode } from "react";
import { isMacOS } from "../../../platform/os";
import { APP_ZOOM_ATTR, APP_ZOOM_OWNER } from "../../../shared/appZoomOwner";
import type { ZoomPanState } from "./useZoomPan";
import { VIEWPORT_PADDING, zoomPercent, type FittedSize, type Size } from "./zoomPanMath";

/**
 * 居中层尺寸。其它平台：不小于测得的视口。macOS（§45）：只给图片 + 留白，铺满交给
 * `min-h-full min-w-full`——横向滚动条占掉的高度、分栏的小数像素都由百分比自己扣掉，图片没贴边时
 * 不会多出一条纵向滚动条。
 */
function centerBoxStyle(
  fitted: FittedSize | null,
  viewport: Size,
  mac: boolean,
): CSSProperties | undefined {
  if (!fitted) return undefined;
  const width = fitted.boundsWidth + VIEWPORT_PADDING;
  const height = fitted.boundsHeight + VIEWPORT_PADDING;
  if (mac) return { width, height };
  return { width: Math.max(viewport.width, width), height: Math.max(viewport.height, height) };
}

export interface ZoomPanCanvasProps {
  view: ZoomPanState;
  src: string;
  name: string;
  /** 外层 frame 的背景与内边距。 */
  frameClassName: string;
  testId?: string;
  /** 图片四周留白层（不含图片本身）的指针处理，查看器据此实现点遮罩关闭。 */
  backdropHandlers?: Pick<DOMAttributes<HTMLDivElement>, "onPointerDown" | "onClick">;
  /** 图片解码失败（如编辑中的 SVG 源码不合法）。 */
  onImageError?: () => void;
  /** 浮在画布上的控件（缩放浮条、切换按钮等）。 */
  children?: ReactNode;
}

/** 视口光标：拖动中 / 可以拖动（图片超出视口）/ 默认。 */
function viewportCursorClass(view: ZoomPanState): string {
  if (view.panning) return "cursor-grabbing";
  return view.pannable ? "cursor-grab" : "";
}

/**
 * 可缩放 / 旋转 / 拖动平移的图片画布：编辑区 `ImagePreview` 与媒体查看器共用。
 * frame 固定尺寸、viewport 内部滚动，测量 frame 以免滚动条出现时 fit 振荡。
 * 滚轮监听与应用缩放的让出标记都在 frame 上，浮条、箭头上滚轮同样只缩放图片。
 */
export function ZoomPanCanvas({
  view,
  src,
  name,
  frameClassName,
  testId,
  backdropHandlers,
  onImageError,
  children,
}: ZoomPanCanvasProps) {
  const { fittedSize, viewportSize, zoom, rotation } = view;
  return (
    <div
      ref={view.frameRef}
      className={`relative h-full w-full overflow-hidden ${frameClassName}`}
      {...{ [APP_ZOOM_ATTR]: APP_ZOOM_OWNER.LOCAL }}
    >
      <div
        ref={view.viewportRef}
        {...view.viewportHandlers}
        className={`h-full w-full overflow-auto overscroll-contain ${viewportCursorClass(view)}`}
        data-testid={testId}
        aria-label={`${name} · ${zoomPercent(zoom)}% · ${rotation}°`}
      >
        <div
          {...backdropHandlers}
          className="flex min-h-full min-w-full items-center justify-center p-4"
          style={centerBoxStyle(fittedSize, viewportSize, isMacOS())}
        >
          <div
            className="relative shrink-0"
            style={
              fittedSize
                ? { width: fittedSize.boundsWidth, height: fittedSize.boundsHeight }
                : undefined
            }
          >
            <img
              ref={view.imageRef}
              src={src}
              alt={name}
              draggable={false}
              onLoad={view.onImageLoad}
              onError={onImageError}
              className="absolute left-1/2 top-1/2 max-w-none select-none object-contain"
              style={{
                ...(fittedSize
                  ? { width: fittedSize.imageWidth, height: fittedSize.imageHeight }
                  : {}),
                transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
              }}
            />
          </div>
        </div>
      </div>
      {children}
    </div>
  );
}
