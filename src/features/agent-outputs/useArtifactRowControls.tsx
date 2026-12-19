import { useRef, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Download, Link2, Paperclip } from "../../shared/ui/icons";
import type { OpenMenuGroups } from "../../components/Chat/chatCards/openMenuTypes";
import {
  copyPathToSystemClipboard,
  copyTextToClipboard,
  supportsSystemFileClipboard,
} from "../../components/Layout/projectFiles/fileActions";
import { deliverPathsToChat, startLocalFileDrag } from "../../platform/localFileDrag";
import { logger } from "../../platform/log";
import { resolveArtifactPath } from "./artifactPath";
import { ARTIFACT_LOG_LABEL } from "./constants";
import { ARTIFACT_MENU_ICON_CLASS, ARTIFACT_MENU_ICON_SIZE } from "./drawerConstants";
import type { ArtifactItem } from "./types";
import { useArtifactActions } from "./useArtifactCard";
import { useArtifactMenu } from "./useArtifactMenu";

export { resolveArtifactPath } from "./artifactPath";

const PRIMARY_POINTER_BUTTON = 0;

function runResolved(item: ArtifactItem, logLabel: string, use: (path: string) => unknown): void {
  void resolveArtifactPath(item)
    .then(use)
    .catch((error: unknown) => logger.error(`${logLabel} error:`, error));
}

/**
 * 产物行（大窗口与收起小窗共用）的交互：按住拖进输入框作为附件、右键菜单、三个常驻操作。
 * `onUsed` 在拖拽开始或执行任一右键操作时调用，调用方据此把这件产物记为已看过。
 */
export function useArtifactRowControls(item: ArtifactItem, label: string, onUsed?: () => void) {
  const { t } = useTranslation("artifacts");
  const actions = useArtifactActions(item);
  // 拖回原行松手时浏览器仍会补发 click，不能因此打开文件。
  const draggedRef = useRef(false);

  const before: OpenMenuGroups = [
    [
      // 系统文件剪贴板在本机不可用时（Linux）不显示「复制文件」。
      ...(supportsSystemFileClipboard()
        ? [
            {
              id: "copyFile",
              label: t("menu.copyFile"),
              icon: Copy,
              run: () => runResolved(item, ARTIFACT_LOG_LABEL.COPY, copyPathToSystemClipboard),
            },
          ]
        : []),
      {
        id: "copyPath",
        label: t("menu.copyPath"),
        icon: Link2,
        run: () => runResolved(item, ARTIFACT_LOG_LABEL.COPY, copyTextToClipboard),
      },
      {
        id: "attach",
        label: t("menu.attach"),
        icon: Paperclip,
        run: () =>
          runResolved(item, ARTIFACT_LOG_LABEL.ATTACH, (path) => deliverPathsToChat([path])),
      },
    ],
  ];
  const after: OpenMenuGroups = [
    [{ id: "saveAs", label: t("menu.saveAs"), icon: Download, run: () => void actions.saveAs() }],
  ];
  const { openMenu, menu } = useArtifactMenu({
    item,
    actions,
    before,
    after,
    iconSize: ARTIFACT_MENU_ICON_SIZE,
    iconClassName: ARTIFACT_MENU_ICON_CLASS,
    onUsed,
  });

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== PRIMARY_POINTER_BUTTON) return;
    if (event.target instanceof Element && event.target.closest("button")) return;
    draggedRef.current = false;
    startLocalFileDrag([item.storedPath], event.clientX, event.clientY, {
      label,
      onDragStart: () => {
        draggedRef.current = true;
        onUsed?.();
      },
    });
  };

  /** 本次 click 是否只是拖拽松手的余波；读一次即复位。 */
  const consumeDrag = () => {
    const dragged = draggedRef.current;
    draggedRef.current = false;
    return dragged;
  };

  return { actions, onPointerDown, onContextMenu: openMenu, consumeDrag, menu };
}
