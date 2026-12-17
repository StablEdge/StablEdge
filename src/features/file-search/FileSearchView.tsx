/**
 * 文件工作区的搜索视图：打开时顶替文件树占满整个文件栏（VS Code 侧边栏视图语义）。
 *
 * 查询状态按工作区分片存在 `fileSearchStore`，切换项目再回来仍保留上次的条件；
 * 异步动作在 `useFileSearchActions`，本组件只做装配与聚焦。
 */
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw, Search, SearchX, X } from "../../shared/ui/icons";

import { WorkspaceHeader } from "../../shared/ui/WorkspaceHeader";
import { WORKSPACE_HEADER_ICON_BUTTON_CLASS } from "../../shared/ui/workspacePaneStyles";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { FileSearchResults, ReplacePreviewList } from "./FileSearchResults";
import { FileSearchToolbar } from "./FileSearchToolbar";
import { EMPTY_FILE_SEARCH_SLICE, fileSearchKey, useFileSearchStore } from "./fileSearchStore";
import { useFileSearchActions } from "./useFileSearchActions";

export function FileSearchView() {
  const { t } = useTranslation("workspace");
  const workspaceUuid = useWorkspaceStore((s) => s.state?.active_workspace?.uuid ?? null);
  const slice = useFileSearchStore((s) => s.byWorkspace[fileSearchKey(workspaceUuid)]);
  const patch = useFileSearchStore((s) => s.patch);
  const closeView = useFileSearchStore((s) => s.closeView);
  const view = slice ?? EMPTY_FILE_SEARCH_SLICE;
  const queryRef = useRef<HTMLInputElement>(null);
  const { runSearch, runReplacePreview, runReplaceApply } = useFileSearchActions(workspaceUuid);

  useEffect(() => {
    queryRef.current?.focus();
    queryRef.current?.select();
  }, [view.focusNonce]);

  const togglePreviewFile = (path: string, selected: boolean) => {
    const current = useFileSearchStore.getState().getSlice(workspaceUuid).replacePreview;
    if (!current) return;
    patch(workspaceUuid, {
      replacePreview: current.map((f) => (f.path === path ? { ...f, selected } : f)),
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader
        rightActions={
          <>
            <button
              type="button"
              onClick={() => void runSearch()}
              disabled={view.searching || !view.query.trim()}
              className={WORKSPACE_HEADER_ICON_BUTTON_CLASS}
              title={t("fileSearch.search")}
              aria-label={t("fileSearch.search")}
            >
              {view.searching ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <RefreshCw size={13} />
              )}
            </button>
            <button
              type="button"
              onClick={closeView}
              className={WORKSPACE_HEADER_ICON_BUTTON_CLASS}
              title={t("fileSearch.backToFiles")}
              aria-label={t("fileSearch.backToFiles")}
            >
              <X size={14} />
            </button>
          </>
        }
        contentClassName="flex items-center gap-1.5 px-1"
      >
        <Search size={14} className="shrink-0 text-fg-muted" />
        <span className="min-w-0 truncate text-body font-medium text-fg">
          {t("fileSearch.title")}
        </span>
      </WorkspaceHeader>

      <FileSearchToolbar
        ref={queryRef}
        view={view}
        onPatch={(next) => patch(workspaceUuid, next)}
        onSearch={() => void runSearch()}
        onPreviewReplace={() => void runReplacePreview()}
      />

      {view.error && (
        <p className="shrink-0 border-b border-line bg-danger/10 px-2 py-1.5 text-caption text-danger">
          {view.error}
        </p>
      )}
      {view.replaceSummary && (
        <p className="shrink-0 border-b border-line px-2 py-1.5 text-caption text-fg-secondary">
          {view.replaceSummary}
        </p>
      )}

      {view.replacePreview ? (
        <ReplacePreviewList
          files={view.replacePreview}
          onToggle={togglePreviewFile}
          onApply={() => void runReplaceApply()}
          applying={view.replacing}
        />
      ) : view.searchId ? (
        <FileSearchResults
          files={view.files}
          matchCount={view.matchCount}
          status={view.status}
          degraded={view.degraded}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-4 text-center text-fg-muted">
          <SearchX size={20} />
          <span className="text-caption">{t("fileSearch.idleHint")}</span>
        </div>
      )}
    </div>
  );
}
