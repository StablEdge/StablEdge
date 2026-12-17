/**
 * 媒体右键菜单（方案 §5）：对话区资源菜单、查看器和编辑区图片预览共用。
 * 媒体自己的项在前，有本机路径时再接「打开方式 / 在文件夹中显示」（复用 `useFileOpenEntries`）。
 */
import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Copy,
  Eye,
  FileImage,
  Link,
  Paperclip,
  Pencil,
  Play,
  Save,
  type LucideIcon,
} from "../../../shared/ui/icons";
import { OpenMenuItems } from "../../../components/Chat/chatCards/OpenMenuItems";
import { useFileOpenEntries } from "../../../components/Chat/chatCards/openMenuEntries";
import type { OpenMenuGroups } from "../../../components/Chat/chatCards/openMenuTypes";
import { openChatFile } from "../../chat-peek/openFromChat";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
  type ContextMenuShellProps,
} from "../../../shared/ui/overlay";
import { convertFormatsFor, convertMediaImage } from "../convert/convertImage";
import { IMAGE_CONVERT_FORMAT } from "../convert/imageConvertConstants";
import {
  addMediaToComposer,
  canAttachInlineMedia,
  copyMediaImage,
  copyMediaPath,
  remoteImageUrl,
  saveMediaAs,
} from "../viewer/mediaActions";
import { MEDIA_VIEWER_EDIT_ENABLED } from "../viewer/mediaViewerConstants";
import type { MediaItem } from "../viewer/mediaViewerTypes";
import { useMediaViewerStore } from "../viewer/mediaViewerStore";
import { openMediaViewer } from "../viewer/openMediaViewer";
import { closeViewerAfter } from "../viewer/runThenClose";
import { buildMediaMenuItems, MEDIA_MENU_ID, type MediaMenuId } from "./buildMediaMenuItems";
import { mediaMenuEntryClosesViewer } from "./mediaMenuCloses";

const ICON_SIZE = 14;
const MENU_BOUNDARY_PADDING = 8;

export interface MediaMenuItemsProps {
  item: MediaItem;
  threadId?: string | null;
  inViewer?: boolean;
  close: () => void;
  /** 在查看器里：把焦点或内容带到别处的项成功后调它关闭查看器。 */
  closeViewer?: () => void;
}

/** 查看器里的菜单：带到别处的项成功后关闭查看器；不在查看器里时原样返回。 */
function useViewerClosing(
  groups: OpenMenuGroups,
  closeViewer: (() => void) | undefined,
): OpenMenuGroups {
  const { t } = useTranslation("chat");
  if (!closeViewer) return groups;
  return closeViewerAfter(
    groups,
    mediaMenuEntryClosesViewer,
    closeViewer,
    t("chat:mediaViewer.error.noComposer"),
  );
}

function useMediaGroups({ item, threadId, inViewer = false }: MediaMenuItemsProps): {
  groups: OpenMenuGroups;
  withOpenEntries: boolean;
} {
  const { t } = useTranslation(["chat", "artifacts"]);
  const isImage = item.kind === "image";
  const layout = buildMediaMenuItems({
    kind: item.kind,
    hasPath: Boolean(item.path),
    inViewer,
    editEnabled: MEDIA_VIEWER_EDIT_ENABLED,
    convertFormats: convertFormatsFor(item),
    hasRemoteUrl: remoteImageUrl(item) !== null,
    canAttachInline: canAttachInlineMedia(item, threadId),
  });
  const entry: Record<MediaMenuId, { label: string; icon: LucideIcon; run: () => unknown }> = {
    [MEDIA_MENU_ID.VIEW]: {
      label: t(item.kind === "video" ? "chat:mediaMenu.play" : "chat:mediaMenu.view"),
      icon: item.kind === "video" ? Play : Eye,
      run: () => openMediaViewer({ item, threadId }, { skipOpenWith: true }),
    },
    [MEDIA_MENU_ID.EDIT]: {
      label: t("chat:mediaMenu.edit"),
      icon: Pencil,
      run: () => {
        if (!inViewer) openMediaViewer({ item, threadId }, { skipOpenWith: true });
        useMediaViewerStore.getState().enterEdit();
      },
    },
    [MEDIA_MENU_ID.SAVE_AS]: {
      label: t("artifacts:menu.saveAs"),
      icon: Save,
      run: () => void saveMediaAs(item),
    },
    [MEDIA_MENU_ID.CONVERT_PNG]: {
      label: t("chat:mediaMenu.convertPng"),
      icon: FileImage,
      run: () => void convertMediaImage(item, IMAGE_CONVERT_FORMAT.PNG),
    },
    [MEDIA_MENU_ID.CONVERT_JPG]: {
      label: t("chat:mediaMenu.convertJpg"),
      icon: FileImage,
      run: () => void convertMediaImage(item, IMAGE_CONVERT_FORMAT.JPG),
    },
    [MEDIA_MENU_ID.COPY_IMAGE]: {
      label: t("chat:mediaMenu.copyImage"),
      icon: Copy,
      run: () => void copyMediaImage(item),
    },
    [MEDIA_MENU_ID.COPY_PATH]: {
      // 图片叫「复制图片链接」：本机文件复制绝对路径，网络图片复制 URL。
      label: t(isImage ? "chat:mediaMenu.copyImageLink" : "artifacts:menu.copyPath"),
      icon: Link,
      run: () => copyMediaPath(item),
    },
    [MEDIA_MENU_ID.ADD_TO_COMPOSER]: {
      label: t("artifacts:menu.attach"),
      icon: Paperclip,
      run: () => addMediaToComposer(item, threadId),
    },
  };
  return {
    groups: layout.groups.map((group) => group.map((id) => ({ id, ...entry[id] }))),
    withOpenEntries: layout.withOpenEntries,
  };
}

function MenuList({ groups, close }: { groups: OpenMenuGroups; close: () => void }) {
  return (
    <OpenMenuItems
      groups={groups}
      close={close}
      itemClassName={contextMenuItemClass()}
      dividerClassName={CONTEXT_MENU_DIVIDER_CLASS}
      iconSize={ICON_SIZE}
      menuItemRole
    />
  );
}

function WithOpenEntries({
  path,
  before,
  close,
  closeViewer,
}: {
  path: string;
  before: OpenMenuGroups;
  close: () => void;
  closeViewer?: () => void;
}) {
  const { groups, load } = useFileOpenEntries({
    path,
    onOpenBuiltin: () => openChatFile(path, { direct: true }),
    withMisc: false,
    before,
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [path]);
  return <MenuList groups={useViewerClosing(groups, closeViewer)} close={close} />;
}

/** 菜单内容（不带外壳）：放进对话区资源菜单。 */
export function MediaMenuItems(props: MediaMenuItemsProps) {
  const { groups, withOpenEntries } = useMediaGroups(props);
  const path = props.item.path;
  const viewerGroups = useViewerClosing(groups, props.closeViewer);
  if (withOpenEntries && path) {
    return (
      <WithOpenEntries
        path={path}
        before={groups}
        close={props.close}
        closeViewer={props.closeViewer}
      />
    );
  }
  return <MenuList groups={viewerGroups} close={props.close} />;
}

export interface MenuAnchor {
  x: number;
  y: number;
}

export interface MediaFloatingMenuProps {
  anchor: MenuAnchor;
  close: () => void;
  testId: string;
  /** 不给时按右键菜单从指针右下方展开；工具栏里的菜单朝图片一侧展开。 */
  placement?: ContextMenuShellProps["placement"];
  children: ReactNode;
}

/** 查看器里的浮动菜单壳（右键菜单、打开方式、工具栏「更多」共用）。 */
export function MediaFloatingMenu({
  anchor,
  close,
  testId,
  placement,
  children,
}: MediaFloatingMenuProps) {
  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      pointerAnchor={anchor}
      boundaryPadding={MENU_BOUNDARY_PADDING}
      className={`${CONTEXT_MENU_OVERLAY_Z_CLASS} ${CONTEXT_MENU_MIN_WIDTH_CLASS}`}
      floatingProps={{ "data-testid": testId, "data-requested-placement": placement }}
      {...(placement ? { placement } : null)}
    >
      {children}
    </ContextMenuShell>
  );
}

/** 带外壳的媒体菜单：查看器 portal 在对话区之外，自己挂右键。 */
export function MediaContextMenu({
  anchor,
  ...props
}: MediaMenuItemsProps & { anchor: MenuAnchor }) {
  return (
    <MediaFloatingMenu anchor={anchor} close={props.close} testId="media-context-menu">
      <MediaMenuItems {...props} />
    </MediaFloatingMenu>
  );
}

/** 查看器顶栏「打开方式」：只列打开方式与在文件夹中显示。 */
export interface MediaOpenWithMenuProps {
  path: string;
  anchor: MenuAnchor;
  close: () => void;
  /** 打开方式 / 在文件夹中显示成功后关闭查看器。 */
  closeViewer?: () => void;
  placement?: ContextMenuShellProps["placement"];
}

export function MediaOpenWithMenu({
  path,
  anchor,
  close,
  closeViewer,
  placement,
}: MediaOpenWithMenuProps) {
  return (
    <MediaFloatingMenu
      anchor={anchor}
      close={close}
      testId="media-open-with-menu"
      placement={placement}
    >
      <WithOpenEntries path={path} before={[]} close={close} closeViewer={closeViewer} />
    </MediaFloatingMenu>
  );
}
