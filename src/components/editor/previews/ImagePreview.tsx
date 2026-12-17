import { useState, type MouseEvent } from "react";
import { MediaContextMenu, type MenuAnchor } from "../../../features/media/menu/MediaMenuItems";
import { pathItem } from "../../../features/media/viewer/mediaSource";
import type { MediaItem } from "../../../features/media/viewer/mediaViewerTypes";
import { useZoomPan } from "../../../features/media/zoom-pan/useZoomPan";
import { ZoomPanCanvas } from "../../../features/media/zoom-pan/ZoomPanCanvas";
import { ZoomPanToolbar } from "../../../features/media/zoom-pan/ZoomPanToolbar";

export interface ImagePreviewProps {
  dataUrl: string;
  name: string;
  /**
   * 缩放 / 旋转的重置键，默认取 `dataUrl`。SVG 预览每次编辑都会换一个 blob 地址，
   * 传文件路径可以在改源码时保留用户的缩放。
   */
  resetKey?: string;
  onImageError?: () => void;
  testId?: string;
  /** 文件路径：给了才有右键菜单（转为 PNG / JPG、复制图片、复制图片链接、添加到输入框…）。 */
  path?: string;
  /** 当前对话（菜单里「查看」按它枚举图片）。 */
  threadId?: string | null;
  /**
   * 右键菜单只按 `path` 读原文件，不带 `dataUrl`。SVG 预览的 `dataUrl` 是随编辑更换、
   * 旧值会被回收的 blob 地址，菜单动作（转换、复制）要读磁盘上的原 svg。
   */
  menuReadsPath?: boolean;
}

const DEFAULT_TEST_ID = "editor-image-preview";

/**
 * 图片只读预览：默认适应窗口；滚轮直接以光标为中心缩放（不用按 Ctrl），
 * 放大超出视口后左键拖动平移，中键随时可拖。
 * 视口向内留出 6px，避免贴边滚动条与分栏 splitter 的透明命中区重叠。
 * 缩放 / 平移逻辑与画布、浮条都与媒体查看器共用（`features/media/zoom-pan`）；
 * 右键菜单与对话区图片、查看器同一份（`MediaContextMenu`）。
 */
export function ImagePreview({
  dataUrl,
  name,
  resetKey,
  onImageError,
  testId = DEFAULT_TEST_ID,
  path,
  threadId = null,
  menuReadsPath = false,
}: ImagePreviewProps) {
  const view = useZoomPan(resetKey ?? dataUrl);
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null);
  const onContextMenu = (event: MouseEvent) => {
    if (!path) return;
    event.preventDefault();
    event.stopPropagation();
    setMenuAnchor({ x: event.clientX, y: event.clientY });
  };
  const menuItem = (filePath: string): MediaItem => {
    const item = pathItem(filePath, "image", name);
    return menuReadsPath ? item : { ...item, src: dataUrl };
  };
  return (
    <div className="h-full w-full" onContextMenu={onContextMenu}>
      <ZoomPanCanvas
        view={view}
        src={dataUrl}
        name={name}
        frameClassName="bg-surface-hover p-1.5"
        testId={testId}
        onImageError={onImageError}
      >
        <ZoomPanToolbar view={view} />
      </ZoomPanCanvas>
      {path && menuAnchor && (
        <MediaContextMenu
          item={menuItem(path)}
          threadId={threadId}
          anchor={menuAnchor}
          close={() => setMenuAnchor(null)}
        />
      )}
    </div>
  );
}
