/**
 * 产物卡共用的右键 /「⋯」菜单和删除确认：产物列表的行卡、对话里的单张大图卡和缩略图条小块都用它。
 *
 * 文件已不在原位置（resolve 失败）时菜单只留「复制路径」和「删除记录」，打开类入口全部不给。
 */
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Download, FolderInput, Trash2 } from "../../shared/ui/icons";
import type { OpenMenuGroups } from "../../components/Chat/chatCards/openMenuTypes";
import { ConfirmModal } from "../../components/Layout/projectFiles/ConfirmModal";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { ARTIFACT_FILE_OWNED_SOURCES } from "./constants";
import type { ArtifactItem } from "./types";
import { useArtifactActions } from "./useArtifactCard";
import { useArtifactMenu } from "./useArtifactMenu";

export function useArtifactCardMenu(item: ArtifactItem, { missing = false } = {}) {
  const { t } = useTranslation("artifacts");
  const actions = useArtifactActions(item);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const deleteEntry = {
    id: "delete",
    label: t(missing ? "menu.deleteRecord" : "menu.delete"),
    icon: Trash2,
    danger: true,
    disabled: !item.id,
    run: () => setConfirmDelete(true),
  };
  const after: OpenMenuGroups = [
    [
      { id: "saveAs", label: t("menu.saveAs"), icon: Download, run: () => void actions.saveAs() },
      ...(actions.saveToProject
        ? [
            {
              id: "saveToProject",
              label: t("menu.saveToProject"),
              icon: FolderInput,
              run: actions.saveToProject,
            },
          ]
        : []),
    ],
    [deleteEntry],
  ];
  const missingGroups: OpenMenuGroups = [
    [
      {
        id: "copyPath",
        label: t("menu.copyPath"),
        icon: Copy,
        run: () => navigator.clipboard?.writeText(item.storedPath),
      },
    ],
    [deleteEntry],
  ];
  const { openMenu, menu, menuOpen } = useArtifactMenu({
    item,
    actions,
    after,
    only: missing ? missingGroups : undefined,
  });

  useEffect(() => {
    if (!confirmDelete) return;
    return useArtifactOutputStore.getState().holdPanel();
  }, [confirmDelete]);

  // 文件已经不在了，删除只会移除记录，确认文案按「保留原文件」那句说。
  const fileOwned = !missing && ARTIFACT_FILE_OWNED_SOURCES.has(item.source || "generated");
  const overlays: ReactNode = (
    <>
      {menu}
      {confirmDelete && (
        <ConfirmModal
          title={t("menu.deleteTitle")}
          message={t(fileOwned ? "menu.deleteFileMessage" : "menu.deleteEntryMessage", {
            name: item.fileName,
          })}
          confirmLabel={t("menu.delete")}
          confirming={actions.busy}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            void actions.remove().finally(() => setConfirmDelete(false));
          }}
        />
      )}
    </>
  );

  return { actions, openMenu, menuOpen, overlays };
}
