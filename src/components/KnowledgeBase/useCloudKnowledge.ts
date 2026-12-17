import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  createStorageFolder,
  deleteStorageFile,
  listStorageFolders,
  listStorageObjects,
  setStorageObjectVisibility,
  type StorageFolderEntry,
  type StorageObject,
  type StorageVisibility,
} from "../../api/storageApi";
import { renameDocument } from "../../api/storageDocumentsApi";
import { logger } from "../../platform/log";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import type { CloudTreePathEntry, CloudTreeRefresh } from "./CloudKnowledgeTree";
import { cloudErrorMessage, renameErrorMessage } from "./cloudErrorMessage";
import { useCloudUpload } from "./useCloudUpload";
import { useCloudLocateFolder } from "../../features/knowledge-base/cloud-link/useCloudLocate";

export type CloudEntry = StorageFolderEntry | StorageObject;

export interface CloudContextMenu {
  x: number;
  y: number;
  entry: CloudEntry;
}

export interface CloudCreateMenu {
  x: number;
  y: number;
  parent: CloudTreePathEntry;
}

const PAGE_SIZE = 100;
const CLOUD_TREE_WIDTH_PREF = "knowledgeBase.cloudTreeWidth";
const CLOUD_TREE_DEFAULT_WIDTH = 240;
const CLOUD_TREE_MIN_WIDTH = 184;
const CLOUD_TREE_MAX_WIDTH = 400;

function clampCloudTreeWidth(width: number): number {
  return Math.min(CLOUD_TREE_MAX_WIDTH, Math.max(CLOUD_TREE_MIN_WIDTH, Math.round(width)));
}

export function useCloudKnowledge() {
  const { t } = useTranslation("kb");
  const treeResizeStartRef = useRef<{ clientX: number; width: number } | null>(null);
  const storedTreeWidth = useUiPreferences((state) => state.values[CLOUD_TREE_WIDTH_PREF]);
  const saveUiPreference = useUiPreferences((state) => state.set);
  const [treeWidth, setTreeWidth] = useState(CLOUD_TREE_DEFAULT_WIDTH);
  const treeWidthRef = useRef(treeWidth);
  const [roots, setRoots] = useState<StorageFolderEntry[]>([]);
  const [path, setPath] = useState<CloudTreePathEntry[]>([]);
  const [objects, setObjects] = useState<StorageObject[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  /** 列表请求序号：只有最后一次发出的请求可以写入列表（清单 U2）。 */
  const listRequestRef = useRef(0);
  const [creatingFolderParent, setCreatingFolderParent] = useState<CloudTreePathEntry | null>(null);
  const [treeRefresh, setTreeRefresh] = useState<CloudTreeRefresh | null>(null);
  const [pendingDelete, setPendingDelete] = useState<StorageObject | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<StorageObject | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [visibilityUpdatingId, setVisibilityUpdatingId] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<StorageObject | null>(null);
  const [contextMenu, setContextMenu] = useState<CloudContextMenu | null>(null);
  const [createMenu, setCreateMenu] = useState<CloudCreateMenu | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentFolder = path.at(-1) ?? null;
  const canCreateFolder = currentFolder?.capabilities.can_create_folder === true;
  const canUpload = currentFolder?.capabilities.can_upload === true;

  useEffect(() => {
    const parsed = Number(storedTreeWidth);
    if (!Number.isFinite(parsed)) return;
    const next = clampCloudTreeWidth(parsed);
    treeWidthRef.current = next;
    setTreeWidth(next);
  }, [storedTreeWidth]);

  const updateTreeWidth = (width: number) => {
    const next = clampCloudTreeWidth(width);
    treeWidthRef.current = next;
    setTreeWidth(next);
  };

  const finishTreeResize = () => {
    if (!treeResizeStartRef.current) return;
    treeResizeStartRef.current = null;
    saveUiPreference(CLOUD_TREE_WIDTH_PREF, String(treeWidthRef.current));
  };

  const errorMessage = useCallback((error: unknown) => cloudErrorMessage(t, error), [t]);

  const loadRoots = useCallback(async () => {
    const seq = ++listRequestRef.current;
    setLoading(true);
    try {
      const nextRoots = await listStorageFolders();
      if (seq !== listRequestRef.current) return;
      setRoots(nextRoots);
      setPath((current) => {
        if (current.length > 0) return current;
        const personal = nextRoots.find((entry) => entry.folder_code === "personal_knowledge");
        if (!personal) return current;
        const department = nextRoots.find(
          (entry) =>
            entry.folder_code === "department_knowledge" && entry.uuid === personal.parent_uuid,
        );
        const personalPath = {
          uuid: personal.uuid,
          name: personal.name,
          capabilities: personal.capabilities,
        };
        return department
          ? [
              {
                uuid: department.uuid,
                name: department.name,
                capabilities: department.capabilities,
              },
              personalPath,
            ]
          : [personalPath];
      });
      setError(null);
    } catch (e) {
      if (seq !== listRequestRef.current) return;
      logger.error("[CloudKnowledgeView] load roots failed", e);
      setRoots([]);
      setError(errorMessage(e));
    } finally {
      if (seq === listRequestRef.current) setLoading(false);
    }
  }, [errorMessage]);

  const loadObjects = useCallback(
    async (parentUuid: string, targetPage: number) => {
      const seq = ++listRequestRef.current;
      setLoading(true);
      try {
        const data = await listStorageObjects(parentUuid, targetPage, PAGE_SIZE);
        if (seq !== listRequestRef.current) return;
        // 删掉末页最后一项后页码会越界：收回到最后一页，由页码变化重新加载（清单 U6）。
        const lastPage = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
        if (targetPage > lastPage) {
          setPage(lastPage);
          return;
        }
        setObjects(data.items);
        setTotal(data.total);
        setError(null);
      } catch (e) {
        if (seq !== listRequestRef.current) return;
        logger.error("[CloudKnowledgeView] load objects failed", e);
        setObjects([]);
        setTotal(0);
        setError(errorMessage(e));
      } finally {
        if (seq === listRequestRef.current) setLoading(false);
      }
    },
    [errorMessage],
  );

  useEffect(() => {
    if (currentFolder) void loadObjects(currentFolder.uuid, page);
    else void loadRoots();
  }, [currentFolder, loadObjects, loadRoots, page]);

  const openFolder = (folder: CloudTreePathEntry) => {
    setPage(1);
    setPath((current) => [...current, folder]);
  };

  // 知识库文档里云盘卡片点「在云盘中定位」：打开文件所在目录。
  const openLocatedPath = useCallback((next: CloudTreePathEntry[]) => {
    setPage(1);
    setPath(next);
  }, []);
  useCloudLocateFolder(openLocatedPath);

  const navigateTo = (index: number) => {
    setPage(1);
    setPath((current) => current.slice(0, index + 1));
  };

  const refreshCurrent = async () => {
    if (currentFolder) await loadObjects(currentFolder.uuid, page);
    else await loadRoots();
  };

  const createFolder = async (name: string) => {
    if (!creatingFolderParent) return;
    const parent = creatingFolderParent;
    setCreatingFolderParent(null);
    try {
      await createStorageFolder(parent.uuid, name);
      // 只让父节点重新拉子目录，其余展开状态保留（清单 U4）。
      setTreeRefresh((current) => ({ parentUuid: parent.uuid, nonce: (current?.nonce ?? 0) + 1 }));
      if (currentFolder?.uuid === parent.uuid) await refreshCurrent();
    } catch (e) {
      logger.error("[CloudKnowledgeView] create folder failed", e);
      setError(errorMessage(e));
    }
  };

  /** 自建目录改名（§5.2 op=rename）：带 updated_at 作写入前提，成功后刷新列表与父节点子目录。 */
  const renameFolder = async (name: string) => {
    const folder = renamingFolder;
    if (!folder) return;
    setRenamingFolder(null);
    try {
      await renameDocument(folder.uuid, name, folder.updated_at);
      if (folder.parent_uuid) {
        const parentUuid = folder.parent_uuid;
        setTreeRefresh((current) => ({ parentUuid, nonce: (current?.nonce ?? 0) + 1 }));
      }
      await refreshCurrent();
    } catch (e) {
      logger.error("[CloudKnowledgeView] rename folder failed", e);
      setError(renameErrorMessage(t, e));
    }
  };

  const upload = useCloudUpload({ onFinished: refreshCurrent, onError: setError });
  const uploadFiles = (files: FileList | null) => upload.uploadFiles(files, currentFolder?.uuid);

  /** 删除先进入待确认状态，确认框确认后才真正调用接口（清单 U1）。 */
  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await deleteStorageFile(pendingDelete.uuid);
      setPendingDelete(null);
      await refreshCurrent();
    } catch (e) {
      logger.error("[CloudKnowledgeView] delete failed", e);
      setPendingDelete(null);
      setError(errorMessage(e));
    } finally {
      setDeleting(false);
    }
  };

  const reportError = (e: unknown) => setError(errorMessage(e));

  const updateVisibility = async (object: StorageObject, visibility: StorageVisibility) => {
    if (!object.capabilities.can_set_visibility || object.visibility === visibility) return;
    setVisibilityUpdatingId(object.uuid);
    setError(null);
    try {
      const updated = await setStorageObjectVisibility(object.uuid, visibility);
      setObjects((current) =>
        current.map((item) =>
          item.uuid === object.uuid
            ? { ...item, visibility, updated_at: updated.updated_at ?? item.updated_at }
            : item,
        ),
      );
    } catch (e) {
      logger.error("[CloudKnowledgeView] update visibility failed", e);
      setError(errorMessage(e));
    } finally {
      setVisibilityUpdatingId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const entries: CloudEntry[] = currentFolder ? objects : [];
  const contextObject =
    contextMenu && "object_kind" in contextMenu.entry ? contextMenu.entry : null;
  return {
    t,
    fileInputRef: upload.fileInputRef,
    replaceInputRef: upload.replaceInputRef,
    startReplace: upload.startReplace,
    replaceFile: upload.replaceFile,
    treeResizeStartRef,
    treeWidth,
    treeWidthRef,
    roots,
    path,
    setPath,
    objects,
    page,
    setPage,
    totalPages,
    loading,
    uploading: upload.uploading,
    uploadProgress: upload.uploadProgress,
    uploadCancellable: upload.cancellable,
    cancelUpload: upload.cancelUpload,
    renamingFolder,
    setRenamingFolder,
    renameFolder,
    creatingFolderParent,
    setCreatingFolderParent,
    treeRefresh,
    pendingDelete,
    setPendingDelete,
    deleting,
    confirmDelete,
    reportError,
    visibilityUpdatingId,
    previewFile,
    setPreviewFile,
    contextMenu,
    setContextMenu,
    createMenu,
    setCreateMenu,
    error,
    currentFolder,
    canCreateFolder,
    canUpload,
    updateTreeWidth,
    finishTreeResize,
    openFolder,
    navigateTo,
    refreshCurrent,
    createFolder,
    uploadFiles,
    uploadPaths: (paths: readonly string[]) => upload.uploadPaths(paths, currentFolder?.uuid),
    updateVisibility,
    entries,
    contextObject,
  };
}
