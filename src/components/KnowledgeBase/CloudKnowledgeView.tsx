import { useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, LockKeyhole } from "../../shared/ui/icons";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { SplitterHitArea } from "../../shared/ui/SplitterHitArea";
import { SPLITTER_BOUNDARY_AT_END, SPLITTER_PLACEMENT } from "../../shared/ui/splitterMetrics";
import { TEAM_AUTH } from "../../flavor/teamAuth";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";
import { NamePromptModal } from "../Layout/projectFiles/NamePromptModal";
import { CloudFilePreviewModal } from "./CloudFilePreviewModal";
import { openCloudFile } from "../../features/open-with/openCloudFile";
import { downloadCloudFile } from "../../features/knowledge-base/cloud-link/downloadCloudFile";
import { CloudKnowledgeTree } from "./CloudKnowledgeTree";
import { CloudKnowledgeContent } from "./CloudKnowledgeContent";
import { CloudKnowledgeMenus } from "./CloudKnowledgeMenus";
import { CloudKnowledgeToolbar } from "./CloudKnowledgeToolbar";
import { useCloudKnowledge } from "./useCloudKnowledge";
import {
  CLOUD_DEFAULT_SORT,
  CLOUD_VIEW,
  CLOUD_VIEW_PREF,
  type CloudSort,
  type CloudViewMode,
} from "./cloudEntryMeta";

export function CloudKnowledgeView() {
  const model = useCloudKnowledge();
  const storedView = useUiPreferences((state) => state.values[CLOUD_VIEW_PREF]);
  const saveUiPreference = useUiPreferences((state) => state.set);
  const view: CloudViewMode = storedView === CLOUD_VIEW.GRID ? CLOUD_VIEW.GRID : CLOUD_VIEW.LIST;
  const [sort, setSort] = useState<CloudSort>(CLOUD_DEFAULT_SORT);
  const {
    t,
    fileInputRef,
    replaceInputRef,
    startReplace,
    replaceFile,
    treeResizeStartRef,
    treeWidth,
    treeWidthRef,
    roots,
    path,
    setPath,
    page,
    setPage,
    totalPages,
    loading,
    uploading,
    uploadProgress,
    uploadCancellable,
    cancelUpload,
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
    uploadPaths,
    updateVisibility,
    entries,
    contextObject,
  } = model;
  return (
    <div className="flex min-h-0 flex-1 bg-surface-muted">
      <aside
        data-testid="cloud-tree-sidebar"
        className="relative flex shrink-0 flex-col border-r border-line bg-surface"
        style={{ width: treeWidth }}
      >
        <div className="flex h-11 shrink-0 items-center px-3.5 text-caption text-fg-muted">
          {t("cloud.tree.location")}
        </div>
        <CloudKnowledgeTree
          roots={roots}
          refreshRequest={treeRefresh}
          onError={reportError}
          selectedUuid={currentFolder?.uuid ?? null}
          onSelect={(nextPath) => {
            setPage(1);
            setPath(nextPath);
          }}
          onCreateFolder={setCreatingFolderParent}
        />
        {/* 热区只占分界线右侧（目录树边框往右），不压目录树贴边的滚动条。 */}
        <SplitterHitArea
          data-testid="cloud-tree-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("cloud.tree.resize")}
          orientation="vertical"
          placement={SPLITTER_PLACEMENT.AFTER}
          boundary={SPLITTER_BOUNDARY_AT_END}
          className="z-10"
          onPointerDown={(event) => {
            event.preventDefault();
            treeResizeStartRef.current = { clientX: event.clientX, width: treeWidthRef.current };
          }}
          onPointerMove={(event) => {
            const start = treeResizeStartRef.current;
            if (!start) return;
            updateTreeWidth(start.width + event.clientX - start.clientX);
          }}
          onPointerUp={(event) => {
            event.currentTarget.releasePointerCapture?.(event.pointerId);
            finishTreeResize();
          }}
          onPointerCancel={finishTreeResize}
        />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col bg-surface">
        <CloudKnowledgeToolbar
          t={t}
          path={path}
          onNavigate={navigateTo}
          view={view}
          onViewChange={(next) => saveUiPreference(CLOUD_VIEW_PREF, next)}
          loading={loading}
          uploading={uploading}
          uploadProgress={uploadProgress}
          uploadCancellable={uploadCancellable}
          onCancelUpload={cancelUpload}
          onRefresh={() => void refreshCurrent()}
          onCreateFolder={
            currentFolder && canCreateFolder ? () => setCreatingFolderParent(currentFolder) : null
          }
          onUpload={currentFolder && canUpload ? () => fileInputRef.current?.click() : null}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => void uploadFiles(event.target.files)}
        />
        <input
          ref={replaceInputRef}
          type="file"
          data-testid="cloud-replace-input"
          className="hidden"
          onChange={(event) => void replaceFile(event.target.files)}
        />

        {error ? (
          <InlineAlert
            tone="danger"
            role="alert"
            icon={<AlertTriangle size={14} />}
            className="mx-4 mt-3 py-2.5"
            actions={<TEAM_AUTH.RealNameWebAction message={error} />}
          >
            <div>{t("cloud.error.title")}</div>
            <div className="mt-0.5 break-all text-fg-muted">{error}</div>
          </InlineAlert>
        ) : null}

        {currentFolder?.capabilities.read_only ? (
          <InlineAlert
            tone="info"
            role="status"
            icon={<LockKeyhole size={14} />}
            className="mx-4 mt-3"
          >
            {t("cloud.readOnly")}
          </InlineAlert>
        ) : null}

        <CloudKnowledgeContent
          t={t}
          loading={loading}
          entries={entries}
          currentFolder={currentFolder}
          view={view}
          sort={sort}
          onSortChange={setSort}
          canUpload={canUpload && !uploading}
          canCreateFolder={canCreateFolder}
          onOpenFolder={openFolder}
          onPreview={(file) => openCloudFile(file, setPreviewFile)}
          onDownload={(file) => void downloadCloudFile(file, "download")}
          onEntryMenu={(point, entry) => setContextMenu({ ...point, entry })}
          onCreateMenu={(point, parent) => setCreateMenu({ ...point, parent })}
          onPickFiles={() => fileInputRef.current?.click()}
          onCreateFolder={() => currentFolder && setCreatingFolderParent(currentFolder)}
          onDrop={(drop) => void uploadPaths(drop.files)}
        />

        <CloudKnowledgeMenus
          t={t}
          contextMenu={contextMenu}
          createMenu={createMenu}
          contextObject={contextObject}
          visibilityUpdatingId={visibilityUpdatingId}
          closeContextMenu={() => setContextMenu(null)}
          closeCreateMenu={() => setCreateMenu(null)}
          onVisibility={(object, visibility) => void updateVisibility(object, visibility)}
          onDelete={setPendingDelete}
          onReplace={startReplace}
          onRenameFolder={setRenamingFolder}
          onDownload={(file, mode) => void downloadCloudFile(file, mode)}
          onCreateFolder={(menu) => {
            setCreateMenu(null);
            setCreatingFolderParent(menu.parent);
          }}
        />

        {currentFolder && totalPages > 1 ? (
          <div className="flex items-center justify-end gap-2 border-t border-line bg-surface px-4 py-2 text-caption text-fg-muted">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              className="rounded p-1 disabled:opacity-40"
            >
              <ChevronLeft size={14} />
            </button>
            <span>{t("cloud.pagination", { page, total: totalPages })}</span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
              className="rounded p-1 disabled:opacity-40"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        ) : null}
      </div>

      {creatingFolderParent ? (
        <NamePromptModal
          title={t("cloud.createFolder.title")}
          placeholder={t("cloud.createFolder.placeholder")}
          initial=""
          onConfirm={(name) => void createFolder(name)}
          onCancel={() => setCreatingFolderParent(null)}
        />
      ) : null}
      {renamingFolder ? (
        <NamePromptModal
          title={t("cloud.rename.title")}
          placeholder={t("cloud.createFolder.placeholder")}
          initial={renamingFolder.name}
          onConfirm={(name) => void renameFolder(name)}
          onCancel={() => setRenamingFolder(null)}
        />
      ) : null}
      {pendingDelete ? (
        <PreviewConfirmDialog
          title={t("cloud.delete.confirmTitle")}
          cancelLabel={t("action.cancel")}
          confirmLabel={t("action.delete")}
          danger
          confirming={deleting}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void confirmDelete()}
        >
          <p className="break-all text-body text-fg-muted">
            {t("cloud.delete.confirmMessage", { name: pendingDelete.name })}
          </p>
        </PreviewConfirmDialog>
      ) : null}
      {previewFile ? (
        <CloudFilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />
      ) : null}
    </div>
  );
}
