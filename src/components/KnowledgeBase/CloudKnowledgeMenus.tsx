import type { TFunction } from "i18next";
import {
  Download,
  FileDown,
  FileUp,
  FolderPlus,
  LockKeyhole,
  Move,
  Pencil,
  Trash2,
  UsersRound,
} from "../../shared/ui/icons";
import type { StorageObject, StorageVisibility } from "../../api/storageApi";
import type { CloudDownloadMode } from "../../features/knowledge-base/cloud-link/downloadCloudFile";
import { ContextMenuShell, contextMenuItemClass } from "../../shared/ui/overlay/ContextMenuShell";
import type { CloudContextMenu, CloudCreateMenu } from "./useCloudKnowledge";

interface Props {
  t: TFunction<"kb">;
  contextMenu: CloudContextMenu | null;
  createMenu: CloudCreateMenu | null;
  contextObject: StorageObject | null;
  visibilityUpdatingId: string | null;
  closeContextMenu: () => void;
  closeCreateMenu: () => void;
  onVisibility: (object: StorageObject, visibility: StorageVisibility) => void;
  onDelete: (object: StorageObject) => void;
  onReplace: (object: StorageObject) => void;
  onRenameFolder: (folder: StorageObject) => void;
  /** 上传的文件（`file`）下载到系统下载目录 / 另存为。 */
  onDownload: (file: StorageObject, mode: CloudDownloadMode) => void;
  onCreateFolder: (menu: CloudCreateMenu) => void;
}

export function CloudKnowledgeMenus(props: Props) {
  const { t, contextMenu, createMenu } = props;
  // 上传的 file 与原生 doc 都按 capabilities 提供入口（清单 U5）。
  const contextObject =
    props.contextObject && props.contextObject.object_kind !== "folder"
      ? props.contextObject
      : null;
  // 目录只开放改名：自建目录的创建人 can_update=true，系统入口目录恒为 false（§4.3）。
  const renamableFolder =
    props.contextObject?.object_kind === "folder" && props.contextObject.capabilities.can_update
      ? props.contextObject
      : null;
  return (
    <>
      <ContextMenuShell
        open={Boolean(contextMenu)}
        onOpenChange={(open) => !open && props.closeContextMenu()}
        pointerAnchor={contextMenu ? { x: contextMenu.x, y: contextMenu.y } : null}
        boundaryPadding={8}
        className="z-[80] min-w-44"
      >
        {renamableFolder ? (
          <button
            type="button"
            onClick={() => {
              props.closeContextMenu();
              props.onRenameFolder(renamableFolder);
            }}
            className={contextMenuItemClass()}
          >
            <Pencil size={15} />
            {t("cloud.rename.action")}
          </button>
        ) : null}
        {contextObject?.object_kind === "file" ? (
          <>
            <button
              type="button"
              onClick={() => {
                props.closeContextMenu();
                props.onDownload(contextObject, "download");
              }}
              className={contextMenuItemClass()}
            >
              <Download size={15} />
              {t("cloud.download.action")}
            </button>
            <button
              type="button"
              onClick={() => {
                props.closeContextMenu();
                props.onDownload(contextObject, "saveAs");
              }}
              className={contextMenuItemClass()}
            >
              <FileDown size={15} />
              {t("cloud.download.saveAs")}
            </button>
          </>
        ) : null}
        {contextObject?.capabilities.can_set_visibility ? (
          <button
            type="button"
            disabled={contextObject.uuid === props.visibilityUpdatingId}
            onClick={() => {
              const visibility = contextObject.visibility === "public" ? "private" : "public";
              props.closeContextMenu();
              props.onVisibility(contextObject, visibility);
            }}
            className={contextMenuItemClass()}
          >
            {contextObject.visibility === "public" ? (
              <LockKeyhole size={15} />
            ) : (
              <UsersRound size={15} />
            )}
            {contextObject.visibility === "public"
              ? t("cloud.visibility.makePrivate")
              : t("cloud.visibility.makePublic")}
          </button>
        ) : null}
        {contextObject?.object_kind === "file" && contextObject.capabilities.can_update ? (
          <button
            type="button"
            onClick={() => {
              props.closeContextMenu();
              props.onReplace(contextObject);
            }}
            className={contextMenuItemClass()}
          >
            <FileUp size={15} />
            {t("cloud.replace.action")}
          </button>
        ) : null}
        {contextObject?.capabilities.can_delete ? (
          <button
            type="button"
            onClick={() => {
              props.closeContextMenu();
              props.onDelete(contextObject);
            }}
            className={contextMenuItemClass({ danger: true })}
          >
            <Trash2 size={15} />
            {t("action.delete")}
          </button>
        ) : null}
        <button
          type="button"
          disabled
          title={t("cloud.moveUnavailable")}
          className={contextMenuItemClass()}
        >
          <Move size={15} />
          {t("action.move")}
        </button>
      </ContextMenuShell>

      <ContextMenuShell
        open={Boolean(createMenu)}
        onOpenChange={(open) => !open && props.closeCreateMenu()}
        pointerAnchor={createMenu ? { x: createMenu.x, y: createMenu.y } : null}
        boundaryPadding={8}
        className="z-[80] min-w-44"
      >
        <button
          type="button"
          onClick={() => createMenu && props.onCreateFolder(createMenu)}
          className={contextMenuItemClass()}
        >
          <FolderPlus size={15} />
          {t("cloud.createFolder.title")}
        </button>
      </ContextMenuShell>
    </>
  );
}
