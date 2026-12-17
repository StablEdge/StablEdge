import { requireAccountScopeToken } from "../../platform/accountScope";
import { useMemo, useState } from "react";
import { FileText, Search } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { getModKeyLabel } from "../../i18n/modKey";
import { openActiveMonacoFind } from "../../features/workspace-search/monacoFind";
import { useChatStore } from "../../stores/chatStore";
import { useEditorStore, type EditorTab } from "../../stores/editorStore";
import { useFileEditActions } from "../../features/editor/pending-edits/useFileEditActions";
import {
  FILE_VIEW_MODE,
  setFileViewMode,
  useFileViewMode,
} from "../../stores/filePreviewModeStore";
import { previewHtmlInBrowserTab, previewHtmlToSide } from "./htmlOpen";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import type { OfficeVersionRecord } from "../../generated/commands";
import type { EditorPaneState } from "../../stores/editorSplitLayout";
import { WORKSPACE_SPLIT_DIRECTION } from "../../stores/workspaceLayoutTree";
import { PaneDropOverlay } from "../../shared/ui/PaneDropOverlay";
import { onTabDragEnd, onTabDragMove, onTabDrop, useTabDropEdge } from "./tabDropZone";
import {
  EDITOR_TAB_BAR_ICON_BUTTON_CLASS,
  WORKSPACE_PANE_FILL_CLASS,
  WORKSPACE_PANE_FRAME_CLASS,
} from "../../shared/ui/workspacePaneStyles";
import { isFileTab, isBrowserTab, isSubAgentTab, isHomeTab } from "../../stores/editorTabs";
import { CicdRunTabBody, isCicdRunTab } from "../../features/cicd";
import { EDITOR_PANE_DATA_ATTR, BROWSER_NEW_TAB_URL, canPreview } from "./constants";
import { EditorTabs } from "./EditorTabs";
import { NewTabMenu } from "./NewTabMenu";
import { EditorFileBody } from "../../features/editor/side-by-side-diff/EditorFileBody";
import { BrowserToolbar } from "./BrowserToolbar";
import { BrowserTabBody } from "./BrowserTabBody";
import { BrowserAgentActingSlot } from "../../features/browser-agent/BrowserAgentActingBar";
import { SubAgentTabBody } from "./SubAgentTabBody";
import { EditorHomeTab } from "./EditorHomeTab";
import { EditorFileToolbar } from "./EditorFileToolbar";
import { EditorStatusBar } from "./EditorStatusBar";
import { EditorPaneSplitControls } from "./EditorPaneSplitControls";
import { EditorPaneKindPinMenu } from "./EditorPaneKindPinMenu";
import { isOfficeDocumentPath } from "./fileKind";
import { clearOfficeDraft } from "../../features/office-save/officeDraftStore";
import {
  OFFICE_UNSAVED_CHOICE,
  closeEditorTabsGuarded,
  confirmOfficeUnsaved,
} from "../../features/office-save/officeUnsavedGuard";
import { ConfirmModal } from "../Layout/projectFiles/ConfirmModal";
import { RestoreSafeModeNotice } from "../../features/editor/restore-safe-mode/RestoreSafeModeNotice";

/**
 * 单个编辑器分屏：渲染本分屏名下的标签条、工具条、主体与状态条。
 *
 * 标签数据来自全局 `tabs`（按归属过滤为 `ownedTabs`），激活标签为本分屏的
 * `activeTabId`。预览 / office 版本等是分屏内的局部 UI 态。新建网页 / 终端、激活
 * 标签前先把本分屏置为 active pane，使新 tab 落到这里。
 *
 * `borrowedTabId` 是正被编辑器之外的视图（对话临时预览窗）渲染的标签：它恰好是本分屏的
 * 激活标签时主体留空，同一个 Monaco / WebView 不在两处同时挂载。
 */
export function EditorPane({
  pane,
  ownedTabs,
  isActive,
  canSplit,
  canClose,
  borrowedTabId = null,
}: {
  pane: EditorPaneState;
  ownedTabs: EditorTab[];
  isActive: boolean;
  canSplit: boolean;
  canClose: boolean;
  borrowedTabId?: string | null;
}) {
  const { t } = useTranslation("editor");
  const dropEdge = useTabDropEdge(pane.id);
  const { t: tw } = useTranslation("workspace");
  const setContent = useEditorStore((s) => s.setContent);
  const save = useEditorStore((s) => s.save);
  const revert = useEditorStore((s) => s.revert);
  const reloadFromDisk = useEditorStore((s) => s.reloadFromDisk);
  const openBrowserTab = useEditorStore((s) => s.openBrowserTab);
  const reorderTab = useEditorStore((s) => s.reorderTab);
  const mergeTabIntoPane = useEditorStore((s) => s.mergeTabIntoPane);
  const selectTabInPane = useEditorStore((s) => s.selectTabInPane);
  const setActivePane = useEditorStore((s) => s.setActivePane);
  const splitPane = useEditorStore((s) => s.splitPane);
  const closeEditorPane = useEditorStore((s) => s.closeEditorPane);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const [selectedCharsByPath, setSelectedCharsByPath] = useState<Record<string, number>>({});
  const [officeVersionsOpen, setOfficeVersionsOpen] = useState(false);
  const [officeVersions, setOfficeVersions] = useState<OfficeVersionRecord[]>([]);
  const [officeVersionError, setOfficeVersionError] = useState("");
  const [officeVersionLoading, setOfficeVersionLoading] = useState(false);

  const selected = ownedTabs.find((t) => t.id === pane.activeTabId) ?? null;
  const active = selected && selected.id === borrowedTabId ? null : selected;
  const fileActive = active && isFileTab(active) ? active : null;
  const browserActive = active && isBrowserTab(active) ? active : null;
  const subAgentActive = active && isSubAgentTab(active) ? active : null;
  const homeActive = active ? isHomeTab(active) : false;
  const cicdActive = active && isCicdRunTab(active) ? active : null;
  const documentContent = useEditorStore((s) =>
    fileActive ? s.documentContentByPath[fileActive.path] : undefined,
  );
  const fileDocumentTab = useMemo(
    () =>
      fileActive && documentContent !== undefined
        ? { ...fileActive, content: documentContent }
        : fileActive,
    [documentContent, fileActive],
  );

  const focusPane = () => {
    if (!isActive) setActivePane(pane.id);
  };

  const showPreviewToggle = fileActive ? canPreview(fileActive.path) : false;
  const viewMode = useFileViewMode(fileActive?.path);
  const previewing = fileActive ? viewMode !== FILE_VIEW_MODE.CODE : false;
  const selectedChars = fileActive ? (selectedCharsByPath[fileActive.path] ?? 0) : 0;
  // 「保留 / 撤销全部」按改动归属的对话执行：可能是当前对话，也可能是本项目别的对话。
  const edits = useFileEditActions(fileActive, activeThreadId);
  const officeActive = fileActive && isOfficeDocumentPath(fileActive.path) ? fileActive : null;

  const loadOfficeVersions = async () => {
    if (!officeActive) return;
    setOfficeVersionLoading(true);
    setOfficeVersionError("");
    try {
      // 按文件跨对话聚合：人工保存、Agent 改动、恢复前快照都在这里。
      const next = await invokeCmd(CMD.OFFICE_VERSION_LIST_ALL, { path: officeActive.path });
      setOfficeVersions(next);
    } catch (e) {
      setOfficeVersionError(`${t("office.version.loadFailed")}: ${String(e)}`);
    } finally {
      setOfficeVersionLoading(false);
      setOfficeVersionsOpen(true);
    }
  };
  const toggleOfficeVersions = () => {
    if (officeVersionsOpen) {
      setOfficeVersionsOpen(false);
      return;
    }
    void loadOfficeVersions();
  };
  const restoreOfficeVersion = async (version: OfficeVersionRecord) => {
    if (!officeActive) return;
    // 恢复会覆盖编辑器里未保存的修改，先问一次。
    setOfficeVersionsOpen(false);
    const choice = await confirmOfficeUnsaved([officeActive.path]);
    if (choice === OFFICE_UNSAVED_CHOICE.CANCELLED) return;
    try {
      // 宿主覆盖前会先把当前内容记成 pre_restore 版本，恢复可以再撤回。
      await invokeCmd(CMD.OFFICE_VERSION_RESTORE, {
        path: officeActive.path,
        threadId: version.threadId,
        versionId: version.versionId,
        scopeToken: requireAccountScopeToken(),
      });
      clearOfficeDraft(officeActive.path);
      await reloadFromDisk(officeActive.path);
      setOfficeVersionsOpen(false);
    } catch (e) {
      const message = `${t("office.version.loadFailed")}: ${String(e)}`;
      setOfficeVersionError(message);
      logger.error(`恢复 Office 版本失败 (${officeActive.path}): ${message}`);
    }
  };

  return (
    <div
      {...{ [EDITOR_PANE_DATA_ATTR]: pane.id }}
      data-workspace-pane-kind="editor"
      onMouseDownCapture={focusPane}
      className={`relative ${WORKSPACE_PANE_FILL_CLASS} ${WORKSPACE_PANE_FRAME_CLASS}`}
    >
      <EditorTabs
        tabs={ownedTabs}
        activeKey={pane.activeTabId}
        paneId={pane.id}
        onSelect={(id) => selectTabInPane(pane.id, id)}
        onClose={(id) => void closeEditorTabsGuarded([id])}
        onReorder={reorderTab}
        onTabBarDrop={mergeTabIntoPane}
        onExternalDragMove={onTabDragMove}
        onExternalDrop={onTabDrop}
        onExternalDragEnd={onTabDragEnd}
        canSplit={canSplit}
        rightActions={
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => {
                setActivePane(pane.id);
                openActiveMonacoFind();
              }}
              className={EDITOR_TAB_BAR_ICON_BUTTON_CLASS}
              title={`${tw("editorFind.open")} (${getModKeyLabel()}+F)`}
              aria-label={tw("editorFind.open")}
            >
              <Search size={14} />
            </button>
            <NewTabMenu
              onNewWebpage={() => {
                setActivePane(pane.id);
                openBrowserTab({ url: BROWSER_NEW_TAB_URL, forceNew: true });
              }}
            />
            {/* 只有一个分屏时「固定到某个分屏」没有意义，避免占位。 */}
            {canClose && <EditorPaneKindPinMenu paneId={pane.id} />}
            <EditorPaneSplitControls
              canSplit={canSplit}
              canClose={canClose}
              onSplitRight={() => splitPane(WORKSPACE_SPLIT_DIRECTION.ROW, pane.id)}
              onSplitDown={() => splitPane(WORKSPACE_SPLIT_DIRECTION.COLUMN, pane.id)}
              onClose={() => closeEditorPane(pane.id)}
            />
          </div>
        }
      />

      {fileActive && !officeActive && (
        <EditorFileToolbar
          fileActive={fileActive}
          viewMode={viewMode}
          canConfirmAll={edits.canConfirmAll}
          confirmingAll={edits.confirmingAll}
          revertingAll={edits.revertingAll}
          onViewModeChange={(mode) => setFileViewMode(fileActive.path, mode)}
          onPreviewInBrowser={() => previewHtmlInBrowserTab(fileActive.path, fileActive.name)}
          onPreviewInBrowserToSide={() =>
            previewHtmlToSide(fileActive.path, fileActive.name, pane.id)
          }
          onRevert={() => revert(fileActive.path)}
          onConfirmAll={() => void edits.confirmAll()}
          onRevertAll={edits.requestRevertAll}
          onSave={() => save(fileActive.path)}
        />
      )}

      {browserActive && <BrowserToolbar tab={browserActive} />}
      {isActive && <RestoreSafeModeNotice />}

      <div className="flex-1 min-h-0">
        {homeActive ? (
          <EditorHomeTab />
        ) : subAgentActive ? (
          <SubAgentTabBody tab={subAgentActive} />
        ) : cicdActive ? (
          <CicdRunTabBody tab={cicdActive} />
        ) : browserActive ? (
          <BrowserAgentActingSlot tab={browserActive}>
            <BrowserTabBody tab={browserActive} />
          </BrowserAgentActingSlot>
        ) : fileDocumentTab ? (
          <EditorFileBody
            tab={fileDocumentTab}
            preview={showPreviewToggle && previewing}
            viewMode={showPreviewToggle ? viewMode : undefined}
            threadId={activeThreadId}
            onChange={(v) => setContent(fileDocumentTab.path, v)}
            onSave={() => save(fileDocumentTab.path)}
            onSelectionCharsChange={(count) =>
              setSelectedCharsByPath((m) => ({ ...m, [fileDocumentTab.path]: count }))
            }
          />
        ) : (
          <div className="h-full flex flex-col items-center justify-center gap-1 text-fg-muted">
            <FileText size={20} />
            <span className="text-body">{t("split.emptyHint")}</span>
            <span className="text-body">{t("file.emptyHint")}</span>
          </div>
        )}
      </div>

      <EditorStatusBar
        active={active}
        selectedChars={selectedChars}
        officeVersionsOpen={officeVersionsOpen}
        officeVersions={officeVersions}
        officeVersionError={officeVersionError}
        officeVersionLoading={officeVersionLoading}
        onToggleOfficeVersions={toggleOfficeVersions}
        onRestoreOfficeVersion={(version) => void restoreOfficeVersion(version)}
      />

      <PaneDropOverlay edge={dropEdge} />
      {edits.revertAllRequest && (
        <ConfirmModal
          title={t("file.editRevertAllConfirmTitle")}
          message={t("file.editRevertAllConfirmMessage")}
          confirmLabel={t("file.editRevertAll")}
          onConfirm={() => void edits.revertAll()}
          onCancel={edits.cancelRevertAll}
        />
      )}
    </div>
  );
}
