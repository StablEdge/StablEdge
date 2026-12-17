import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Paperclip, Pencil, Save } from "../../../shared/ui/icons";
import { MediaOpenWithMenu, type MenuAnchor } from "../menu/MediaMenuItems";
import { addMediaToComposer, mediaT, saveMediaAs } from "./mediaActions";
import { canEditMediaItem } from "./mediaEditActions";
import { MediaToolbar, type MediaToolbarAction } from "./MediaToolbar";
import { toolbarMenuAnchor } from "./mediaViewerLayout";
import { MEDIA_TOOLBAR_ICON_SIZE as ICON_SIZE } from "./MediaToolbarButton";
import {
  MEDIA_FAILURE_KIND,
  MEDIA_OPEN_WITH_MENU_PLACEMENT,
  MEDIA_TOOLBAR_PLACEMENT,
  type MediaToolbarPlacement,
} from "./mediaViewerConstants";
import type { MediaItem } from "./mediaViewerTypes";
import { runThenCloseOrReport } from "./runThenClose";

export interface MediaViewerToolbarProps {
  item: MediaItem;
  onClose: () => void;
  onEdit: () => void;
  /** 缩放 / 旋转组的挂载点（图片舞台经 portal 渲染进来）。 */
  onToolsSlot: (slot: HTMLElement | null) => void;
  placement?: MediaToolbarPlacement;
}

export interface MediaViewerTitleProps {
  name: string;
  /** 尺寸（`1920 × 1080`）、计数（`3 / 12`）或视频大小；为空的不显示。 */
  details: readonly (string | null)[];
}

/** 文件名行（只放文字）：文件名 + 尺寸 + 第几张。 */
export function MediaViewerTitle({ name, details }: MediaViewerTitleProps) {
  return (
    <>
      <span className="min-w-0 truncate text-body font-medium">{name}</span>
      {details
        .filter((detail): detail is string => Boolean(detail))
        .map((detail) => (
          <span
            key={detail}
            className="shrink-0 text-caption tabular-nums text-on-scrim/70"
            data-testid="media-viewer-meta"
          >
            {detail}
          </span>
        ))}
    </>
  );
}

/** 查看态工具栏：缩放旋转 | 编辑、添加到输入框、另存为、打开方式 | 关闭。 */
export function MediaViewerToolbar({
  item,
  onClose,
  onEdit,
  onToolsSlot,
  placement = MEDIA_TOOLBAR_PLACEMENT,
}: MediaViewerToolbarProps) {
  const { t } = useTranslation(["chat", "artifacts"]);
  const [openWithAnchor, setOpenWithAnchor] = useState<MenuAnchor | null>(null);
  const path = item.path;
  const actions: MediaToolbarAction[] = [];
  if (canEditMediaItem(item)) {
    actions.push({
      id: "edit",
      text: true,
      label: t("chat:mediaMenu.edit"),
      icon: <Pencil size={ICON_SIZE} />,
      onSelect: onEdit,
    });
  }
  if (path) {
    actions.push({
      id: "attach",
      text: true,
      label: t("artifacts:menu.attach"),
      icon: <Paperclip size={ICON_SIZE} />,
      onSelect: () =>
        void runThenCloseOrReport(() => addMediaToComposer(item), onClose, {
          kind: MEDIA_FAILURE_KIND.ATTACH,
          title: mediaT("imageEditor.attachFailed"),
          falseResultMessage: mediaT("mediaViewer.error.noComposer"),
        }),
    });
  }
  actions.push({
    id: "saveAs",
    text: true,
    label: t("artifacts:action.saveAs"),
    icon: <Save size={ICON_SIZE} />,
    onSelect: () => void saveMediaAs(item),
  });
  if (path) {
    actions.push({
      id: "openWith",
      label: t("chat:mediaViewer.openWith"),
      icon: <ArrowUpRight size={ICON_SIZE} />,
      onSelect: (rect) => setOpenWithAnchor(toolbarMenuAnchor(rect, placement)),
    });
  }

  return (
    <>
      <MediaToolbar
        testId="media-viewer-toolbar"
        label={item.name}
        onToolsSlot={onToolsSlot}
        actions={actions}
        closeLabel={t("chat:mediaViewer.close")}
        onClose={onClose}
        placement={placement}
      />
      {path && openWithAnchor && (
        <MediaOpenWithMenu
          path={path}
          anchor={openWithAnchor}
          placement={MEDIA_OPEN_WITH_MENU_PLACEMENT[placement]}
          close={() => setOpenWithAnchor(null)}
          closeViewer={onClose}
        />
      )}
    </>
  );
}
