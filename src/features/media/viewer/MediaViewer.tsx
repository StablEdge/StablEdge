/**
 * 媒体查看器（方案 §3）：聊天图片灯箱的升级版。
 * 图片可缩放并左右切换整段对话的图片；视频用原生播放器，只看当前一个。
 * 版式见 `MediaViewerFrame`：顶部文件名行 + 舞台 + 一条工具栏（默认在底部），
 * 根节点从标题栏下方开始（`TITLEBAR_OFFSET_TOP_CLASS`），系统窗口按钮始终可见可点。
 * 编辑模式（方案 §6）整块交给 `MediaEditMode`：不切换、点遮罩不关、不弹右键菜单。
 * 点遮罩空白处关闭见 `useBackdropDismiss`：根、文件名行、舞台、工具栏行和画布留白层都算遮罩。
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useOverlayBrowserAvoidance } from "../../../shared/ui/overlay/browserAvoidance";
import { formatBytes } from "../../../shared/format/bytes";
import { APP_ZOOM_ATTR, APP_ZOOM_OWNER } from "../../../shared/appZoomOwner";
import { TITLEBAR_OFFSET_TOP_CLASS } from "../../../components/chrome/titlebarLayout";
import { registerMediaViewerOpener } from "../../open-with/openWith";
import { MediaContextMenu, type MenuAnchor } from "../menu/MediaMenuItems";
import type { Size } from "../zoom-pan/zoomPanMath";
import { MediaEditMode } from "./MediaEditMode";
import { MediaImageStage, type MediaNavLeft } from "./MediaImageStage";
import { MediaVideoStage } from "./MediaVideoStage";
import { MediaViewerCaption } from "./MediaViewerCaption";
import { MediaViewerErrorBar } from "./MediaViewerErrorBar";
import { MediaViewerFrame } from "./MediaViewerFrame";
import { MediaViewerTitle, MediaViewerToolbar } from "./MediaViewerToolbar";
import { pathItem } from "./mediaSource";
import { MEDIA_I18N_NS, MEDIA_VIEWER_Z_CLASS } from "./mediaViewerConstants";
import { currentMediaItem, useMediaViewerStore } from "./mediaViewerStore";
import { openMediaViewer } from "./openMediaViewer";
import { useBackdropDismiss } from "./useBackdropDismiss";
import { useMediaSource } from "./useMediaSource";
import { useMediaViewerKeys } from "./useMediaViewerKeys";
import { useVideoBlobUrl } from "./useVideoBlobUrl";

/** 根节点：铺满标题栏以下的窗口区域。 */
export const MEDIA_VIEWER_ROOT_CLASS = `fixed inset-x-0 bottom-0 ${TITLEBAR_OFFSET_TOP_CLASS} ${MEDIA_VIEWER_Z_CLASS} flex flex-col bg-scrim backdrop-blur-sm`;

/** 「打开方式」解析出 `mediaViewer` 时（路径链接、产物卡等）由这里接手。 */
function useRegisterOpener(): void {
  useEffect(
    () =>
      registerMediaViewerOpener((path) =>
        openMediaViewer({ item: pathItem(path, "video") }, { skipOpenWith: true }),
      ),
    [],
  );
}

interface NaturalSizeEntry {
  key: string;
  size: Size;
}

export function MediaViewer() {
  useRegisterOpener();
  const { t } = useTranslation(MEDIA_I18N_NS);
  const items = useMediaViewerStore((state) => state.items);
  const index = useMediaViewerStore((state) => state.index);
  const threadId = useMediaViewerStore((state) => state.threadId);
  const origin = useMediaViewerStore((state) => state.origin);
  const editMode = useMediaViewerStore((state) => state.editMode);
  const enterEdit = useMediaViewerStore((state) => state.enterEdit);
  const exitEdit = useMediaViewerStore((state) => state.exitEdit);
  const close = useMediaViewerStore((state) => state.close);
  const next = useMediaViewerStore((state) => state.next);
  const prev = useMediaViewerStore((state) => state.prev);
  const item = currentMediaItem({ items, index });
  const open = Boolean(item);
  const isVideo = item?.kind === "video";
  const editing = editMode && item?.kind === "image";
  const imageSource = useMediaSource(items, index);
  const videoSource = useVideoBlobUrl(isVideo ? item?.path : undefined);
  const fitRef = useRef<(() => void) | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null);
  const [toolsSlot, setToolsSlot] = useState<HTMLElement | null>(null);
  const [natural, setNatural] = useState<NaturalSizeEntry | null>(null);
  const [toolbarLift, setToolbarLift] = useState(0);
  const [navLeft, setNavLeft] = useState<MediaNavLeft | null>(null);
  useOverlayBrowserAvoidance(open);
  const backdrop = useBackdropDismiss(!editing && !menuAnchor, close);
  const sourceKey = item?.sourceKey;
  const onNaturalSize = useCallback(
    (size: Size) => {
      if (sourceKey) setNatural({ key: sourceKey, size });
    },
    [sourceKey],
  );

  useEffect(() => setMenuAnchor(null), [item?.sourceKey, editing]);
  // 关闭后清零：下次打开别的图，量到尺寸之前工具栏停在底部，而不是沿用上次的位置。
  useEffect(() => {
    if (!open) {
      setToolbarLift(0);
      setNavLeft(null);
    }
  }, [open]);

  // 编辑模式的键位（含 Esc）由 ImageAnnotator 接管；这里整体停用，方向键不切换。
  useMediaViewerKeys({
    enabled: open && !menuAnchor && !editing,
    isVideo,
    onPrev: prev,
    onNext: next,
    onClose: close,
    onFit: () => fitRef.current?.(),
  });

  if (!item) return null;
  const naturalSize = natural?.key === item.sourceKey ? natural.size : null;
  const details = isVideo
    ? [videoSource.size !== null ? formatBytes(videoSource.size) : null]
    : [
        naturalSize ? `${naturalSize.width} × ${naturalSize.height}` : null,
        items.length > 1 ? t("mediaViewer.count", { index: index + 1, total: items.length }) : null,
      ];
  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!editing) setMenuAnchor({ x: event.clientX, y: event.clientY });
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={item.name}
      data-testid="media-viewer"
      {...{ [APP_ZOOM_ATTR]: APP_ZOOM_OWNER.MODAL }}
      className={MEDIA_VIEWER_ROOT_CLASS}
      {...backdrop}
      onContextMenu={editing ? onContextMenu : undefined}
    >
      {editing ? (
        <MediaEditMode
          key={item.sourceKey}
          item={item}
          source={imageSource}
          threadId={threadId}
          origin={origin}
          onExit={exitEdit}
          onClose={close}
        />
      ) : (
        <MediaViewerFrame
          title={<MediaViewerTitle name={item.name} details={details} />}
          backdrop={backdrop}
          onStageContextMenu={onContextMenu}
          toolbarLift={isVideo ? 0 : toolbarLift}
          footer={item.caption && <MediaViewerCaption caption={item.caption} backdrop={backdrop} />}
          stage={
            isVideo ? (
              <MediaVideoStage item={item} source={videoSource} onClose={close} />
            ) : (
              <MediaImageStage
                item={item}
                source={imageSource}
                fitRef={fitRef}
                index={index}
                total={items.length}
                onPrev={prev}
                onNext={next}
                backdropHandlers={backdrop}
                toolbarSlot={toolsSlot}
                onNaturalSize={onNaturalSize}
                onToolbarLift={setToolbarLift}
                onNavLeft={setNavLeft}
                lastNavLeft={navLeft}
              />
            )
          }
          toolbar={
            <MediaViewerToolbar
              item={item}
              onClose={close}
              onEdit={enterEdit}
              onToolsSlot={setToolsSlot}
            />
          }
        />
      )}
      {!editing && menuAnchor && (
        <MediaContextMenu
          item={item}
          threadId={threadId}
          inViewer
          anchor={menuAnchor}
          close={() => setMenuAnchor(null)}
          closeViewer={close}
        />
      )}
      <MediaViewerErrorBar />
    </div>,
    document.body,
  );
}
