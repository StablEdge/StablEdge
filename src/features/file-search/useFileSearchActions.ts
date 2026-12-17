/**
 * 搜索视图的三个异步动作：检索、替换预览、应用替换。
 *
 * 每次动作重新从 store 取一次最新分片，避免闭包捕获过期条件。检索根不由前端
 * 决定——只把当前激活工作区 uuid 透传给宿主，由 `resolve_active_workspace`
 * 校验并解析（无激活工作区时回退到 projects_home）。
 */
import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import {
  applyWorkspaceReplace,
  previewWorkspaceReplace,
  startWorkspaceSearch,
  toReplacePreviewFiles,
} from "./fileSearchApi";
import { useFileSearchStore } from "./fileSearchStore";

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function newSearchId(): string {
  return crypto.randomUUID();
}

export interface FileSearchActions {
  runSearch: () => Promise<void>;
  runReplacePreview: () => Promise<void>;
  runReplaceApply: () => Promise<void>;
}

export function useFileSearchActions(workspaceUuid: string | null): FileSearchActions {
  const { t } = useTranslation("workspace");
  const patch = useFileSearchStore((s) => s.patch);

  const runSearch = useCallback(async () => {
    const current = useFileSearchStore.getState().getSlice(workspaceUuid);
    const query = current.query.trim();
    if (!query || current.searching) return;
    const searchId = newSearchId();
    patch(workspaceUuid, {
      searching: true,
      searchId,
      error: null,
      replacePreview: null,
      replaceToken: null,
      replaceSummary: null,
      status: null,
    });
    try {
      const result = await startWorkspaceSearch({
        searchId,
        query,
        mode: current.mode,
        caseSensitive: current.caseSensitive,
        wholeWord: current.wholeWord,
        regex: current.regex,
        include: current.include,
        exclude: current.exclude,
        workspaceUuid,
      });
      // 期间可能已发起新检索：仅最新一次的结果可落盘。
      if (useFileSearchStore.getState().getSlice(workspaceUuid).searchId !== searchId) return;
      patch(workspaceUuid, {
        searching: false,
        files: result.files,
        matchCount: result.matchCount,
        status: result.status,
        degraded: result.degraded,
      });
    } catch (error) {
      if (useFileSearchStore.getState().getSlice(workspaceUuid).searchId !== searchId) return;
      patch(workspaceUuid, { searching: false, error: errText(error), files: [], matchCount: 0 });
    }
  }, [patch, workspaceUuid]);

  const runReplacePreview = useCallback(async () => {
    const current = useFileSearchStore.getState().getSlice(workspaceUuid);
    if (!current.query.trim() || current.searching || current.replacing) return;
    patch(workspaceUuid, { searching: true, error: null, replaceSummary: null });
    try {
      const result = await previewWorkspaceReplace({
        searchId: newSearchId(),
        query: current.query,
        replacement: current.replacement,
        caseSensitive: current.caseSensitive,
        wholeWord: current.wholeWord,
        regex: current.regex,
        include: current.include,
        exclude: current.exclude,
        workspaceUuid,
        selectedPaths: current.files.map((f) => f.path),
      });
      patch(workspaceUuid, {
        searching: false,
        replaceToken: result.token,
        replacePreview: toReplacePreviewFiles(result.files),
      });
    } catch (error) {
      patch(workspaceUuid, { searching: false, error: errText(error) });
    }
  }, [patch, workspaceUuid]);

  const runReplaceApply = useCallback(async () => {
    const current = useFileSearchStore.getState().getSlice(workspaceUuid);
    if (!current.replaceToken || !current.replacePreview) return;
    const selectedPaths = current.replacePreview.filter((f) => f.selected).map((f) => f.path);
    if (selectedPaths.length === 0) return;
    patch(workspaceUuid, { replacing: true, error: null });
    try {
      const result = await applyWorkspaceReplace({
        token: current.replaceToken,
        selectedPaths,
      });
      patch(workspaceUuid, {
        replacing: false,
        replaceSummary: t("fileSearch.replaceDone", {
          ok: result.okCount,
          conflict: result.conflictCount,
          error: result.errorCount,
        }),
        replacePreview: null,
        replaceToken: null,
      });
      void runSearch();
    } catch (error) {
      patch(workspaceUuid, { replacing: false, error: errText(error) });
    }
  }, [patch, runSearch, t, workspaceUuid]);

  return { runSearch, runReplacePreview, runReplaceApply };
}
