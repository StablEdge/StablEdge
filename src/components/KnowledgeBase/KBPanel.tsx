import { useCallback, useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
// 本文件不直引 `@tauri-apps/api/*`（§7.4）：请求一律经宿主代发。
import { Upload, FileText, Folder, Loader2, Trash2, X } from "../../shared/ui/icons";
import {
  PageFilterChips,
  PageHeader,
  PagePrimaryButton,
  PageSearchInput,
} from "../../shared/ui/PageHeader";
import { pageBodyIntroAnchor } from "../../shared/ui/pageIntroAnchors";
import {
  PAGE_BODY_PADDING_CLASS,
  PAGE_HEADER_SMALL_ICON_SIZE,
} from "../../shared/ui/pageHeaderStyles";
import type { KBMode } from "./kbTypes";
import { sidecarApiCall, type SidecarGet, type SidecarPost, type SidecarDelete } from "./kbApi";
import { sidecarFetch, SidecarNotReadyError } from "../../platform/sidecar";
import { EmptyState } from "./EmptyState";
import { formatBytes } from "../../shared/format/bytes";
import { useIncrementalRender } from "../../shared/hooks/useIncrementalRender";
import { KBFileDetailDrawer } from "./KBFileDetailDrawer";
import { classifyKbUpload, KB_CONVERT_HINTS, KB_UPLOAD_EXTENSIONS } from "./kbUploadTypes";
import { CloudKnowledgeView } from "./CloudKnowledgeView";
import { KBLocalAlerts } from "./KBLocalAlerts";
import { KBSearchResults } from "./KBSearchResults";
import { TextKbView } from "../../features/knowledge-base/text-kb/TextKbView";
import { KB_DEFAULT_MODE, kbModeTabs, useKbCloudLocate } from "./kbModeTabs";
import { formatDateTime, getLocale } from "../../i18n";
import { logger } from "../../platform/log";

// P1-5 Phase 3：wire shape 真相源来自 sidecar OpenAPI。
// `TreeNodeData` / `SearchResult` 手写契约被生成类型替换——后端扩字段会立刻
// 反映到前端。
type KBTreeData = SidecarGet<"/api/v1/kb/tree">;
type KBTreeNode = KBTreeData["children"][number];
// `/api/v1/kb/search` 的响应不再是裸命中数组：hybrid 在 embedding 未配置时会
// 退成纯全文检索，`mode_used` / `degraded_reason` 让这件事在 UI 上可见，而不是
// 把降级结果当成用户所选模式的结果展示。
type KBSearchData = SidecarGet<"/api/v1/kb/search">;
type KBSearchHit = KBSearchData["hits"][number];
type KBDeleteData = SidecarDelete<"/api/v1/kb/{path}">;

const KB_SEARCH_MODES = ["hybrid", "fulltext", "semantic"] as const;

export function KBPanel() {
  const { t } = useTranslation(["kb", "shell", "usage-intro"]);
  const locale = getLocale();
  const [mode, setMode] = useState<KBMode>(KB_DEFAULT_MODE);
  useKbCloudLocate(setMode);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMode, setSearchMode] = useState<"hybrid" | "fulltext" | "semantic">("hybrid");
  const [localNodes, setLocalNodes] = useState<KBTreeNode[]>([]);
  const [searchResults, setSearchResults] = useState<KBSearchHit[]>([]);
  // 检索实际执行的模式与降级原因；`null` 表示还没检索过或未降级。
  const [searchDegraded, setSearchDegraded] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [searchActive, setSearchActive] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [rejectedUploads, setRejectedUploads] = useState<string[]>([]);
  const [detailPath, setDetailPath] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const {
    visible: visibleLocalNodes,
    hasMore: localHasMore,
    sentinelRef: localSentinelRef,
  } = useIncrementalRender(localNodes);

  /**
   * 本地 KB 操作失败的统一落点。
   *
   * 历史实现是空 `catch`（注释写"sidecar not ready"），于是 `kb_db_path`
   * 长期未下发导致的 `SCOPE_NOT_PUSHED` 被伪装成"知识库为空"，用户看不到
   * 任何线索。这里区分两类：sidecar 还没就绪是启动期瞬态，只写日志；
   * 其余（scope 未推、LanceDB 打不开、解析失败）必须上屏。
   */
  const reportLocalError = useCallback((op: string, e: unknown) => {
    if (e instanceof SidecarNotReadyError) {
      logger.warn(`[KBPanel] sidecar not ready, ${op} skipped`);
      return;
    }
    logger.error(`[KBPanel] ${op} failed:`, e);
    setLocalError(String(e instanceof Error ? e.message : e));
  }, []);

  const loadLocalTree = useCallback(async () => {
    try {
      const data = await sidecarApiCall<KBTreeData>("/api/v1/kb/tree?root=/&depth=5");
      setLocalNodes(data.children.filter((n) => n.path !== "/"));
      setLocalError(null);
    } catch (e) {
      reportLocalError("tree", e);
    }
  }, [reportLocalError]);

  useEffect(() => {
    if (mode === "local") void loadLocalTree();
  }, [loadLocalTree, mode]);

  const handleSearch = async () => {
    if (!searchQuery.trim()) {
      setSearchActive(false);
      setSearchResults([]);
      setSearchDegraded(null);
      return;
    }
    if (mode !== "local") return;
    setLoading(true);
    setSearchActive(true);
    try {
      const data = await sidecarApiCall<KBSearchData>(
        `/api/v1/kb/search?q=${encodeURIComponent(searchQuery)}&mode=${searchMode}&limit=10`,
      );
      setSearchResults(data.hits);
      // 降级只在用户选的模式与实际执行的模式不一致时才提示——纯 fulltext
      // 模式下 `degraded_reason` 恒为空，不该出现任何横幅。
      setSearchDegraded(data.degraded_reason ?? null);
      setLocalError(null);
    } catch (e) {
      setSearchResults([]);
      setSearchDegraded(null);
      reportLocalError("search", e);
    } finally {
      setLoading(false);
    }
  };

  const handleLocalUpload = async (picked: FileList | null) => {
    if (!picked || picked.length === 0) return;
    const files: File[] = [];
    const rejected: string[] = [];
    for (const file of Array.from(picked)) {
      const verdict = classifyKbUpload(file.name);
      if (verdict.kind === "ok") files.push(file);
      else if (verdict.kind === "convert")
        rejected.push(t(KB_CONVERT_HINTS[verdict.ext], { name: file.name }));
      else rejected.push(t("local.upload.unsupported", { name: file.name, ext: verdict.ext }));
    }
    setRejectedUploads(rejected);
    if (files.length === 0) return;
    setUploading(true);
    let uploadFailure: unknown = null;
    try {
      // `/api/v1/kb/upload` 走 multipart 而非 application/json，
      // `SidecarPost<"/api/v1/kb/upload">` 只提供响应 shape（对应
      // `KBUploadResult`）；请求体由浏览器基于 `FormData` 自行拼接
      // `multipart/form-data; boundary=...`，这里**不要**自己设置
      // `Content-Type`。
      //
      // 走 `sidecarFetch` 而不是裸 `fetch` 的关键是：统一端口解析 +
      // 统一 `{ success, error }` envelope 判别——任何一个文件的
      // `resp.ok === false` / `success: false` 都会抛错，落到下方
      // `catch`，避免历史实现"静默吞错 + UI 看起来上传成功"的漏洞。
      for (const file of files) {
        const form = new FormData();
        form.append("file", file);
        form.append("path", "/");
        await sidecarFetch<SidecarPost<"/api/v1/kb/upload">>("/api/v1/kb/upload", {
          method: "POST",
          body: form,
        });
      }
    } catch (e) {
      uploadFailure = e;
    } finally {
      // 部分文件可能已成功入库，无论是否抛错都刷新一次本地树，让 UI 反映
      // 实际 KB 状态。上传错误必须在刷新**之后**才上屏——`loadLocalTree`
      // 成功时会清掉横幅，先报错会被它抹掉。
      await loadLocalTree();
      if (uploadFailure !== null) reportLocalError("upload", uploadFailure);
      setUploading(false);
    }
  };

  const handleLocalDelete = async (path: string) => {
    try {
      await sidecarApiCall<KBDeleteData>(`/api/v1/kb${path}`, {
        method: "DELETE",
      });
      // 详情抽屉正开着被删的那个文件时必须关掉，否则它会一直显示已经不存在
      // 的内容，重新拉取还会撞上 `KB_NODE_NOT_FOUND`。
      if (detailPath === path) setDetailPath(null);
      await loadLocalTree();
    } catch (e) {
      reportLocalError("delete", e);
    }
  };

  const searchModeLabel = (m: "hybrid" | "fulltext" | "semantic") =>
    m === "hybrid"
      ? t("search.mode.hybrid")
      : m === "fulltext"
        ? t("search.mode.fulltext")
        : t("search.mode.semantic");

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <PageHeader
        title={t("nav.kb", { ns: "shell" })}
        description={t("steps.kb.body", { ns: "usage-intro" })}
        tabs={kbModeTabs(mode, setMode, {
          cloud: t("mode.cloud"),
          text: t("mode.text"),
          local: t("mode.local"),
        })}
        actions={
          mode === "local" ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={KB_UPLOAD_EXTENSIONS.join(",")}
                className="hidden"
                onChange={(e) => handleLocalUpload(e.target.files)}
              />
              <PagePrimaryButton onClick={() => fileInputRef.current?.click()} disabled={uploading}>
                {uploading ? (
                  <Loader2 size={PAGE_HEADER_SMALL_ICON_SIZE} className="animate-spin" />
                ) : (
                  <Upload size={PAGE_HEADER_SMALL_ICON_SIZE} />
                )}
                {t("action.upload")}
              </PagePrimaryButton>
            </>
          ) : undefined
        }
        toolbar={
          mode === "local" ? (
            <>
              <PageSearchInput
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleSearch()}
                placeholder={t("search.placeholder")}
              />
              <PageFilterChips
                items={KB_SEARCH_MODES.map((m) => ({ id: m, label: searchModeLabel(m) }))}
                value={searchMode}
                onChange={setSearchMode}
              />
              {searchActive && (
                <button
                  onClick={() => {
                    setSearchActive(false);
                    setSearchResults([]);
                    setSearchQuery("");
                  }}
                  className="ml-auto flex items-center gap-1 px-2 py-1 text-caption text-fg-muted hover:text-fg-secondary"
                >
                  <X size={12} /> {t("search.clear")}
                </button>
              )}
            </>
          ) : undefined
        }
      />

      {mode === "local" && (
        <KBLocalAlerts
          localError={localError}
          rejectedUploads={rejectedUploads}
          onDismissRejected={() => setRejectedUploads([])}
          searchDegraded={searchActive ? searchDegraded : null}
        />
      )}

      {/* 正文区包一层，给页面导览做高亮锚点；三个分区的根都是 flex-1，布局不变。 */}
      <div className="flex min-h-0 flex-1 flex-col" {...pageBodyIntroAnchor}>
        {mode === "cloud" ? (
          <CloudKnowledgeView />
        ) : mode === "text" ? (
          <TextKbView />
        ) : (
          <div className={`flex-1 overflow-y-auto ${PAGE_BODY_PADDING_CLASS}`}>
            {loading ? (
              <div className="flex items-center justify-center h-40">
                <Loader2 size={24} className="animate-spin text-brand-500" />
              </div>
            ) : mode === "local" && searchActive ? (
              <KBSearchResults results={searchResults} onOpen={setDetailPath} />
            ) : mode === "local" ? (
              localNodes.length === 0 ? (
                <EmptyState label={t("empty.local")} />
              ) : (
                <div className="space-y-1">
                  {visibleLocalNodes.map((node) => (
                    <div
                      key={node.path}
                      className="group flex items-center gap-2 rounded-lg px-3 py-2 transition-colors hover:bg-surface-hover"
                    >
                      {node.is_dir ? (
                        <Folder size={16} className="text-brand shrink-0" />
                      ) : (
                        <FileText size={16} className="text-info shrink-0" />
                      )}
                      {/* 文件行可点击打开只读详情；目录没有详情可看，保持静态文本
                      而不是给一个点了没反应的按钮。 */}
                      {node.is_dir ? (
                        <span className="text-body text-fg-secondary truncate flex-1">
                          {node.name || node.path}
                        </span>
                      ) : (
                        <button
                          onClick={() => setDetailPath(node.path)}
                          className="min-w-0 flex-1 truncate text-left text-body text-fg-secondary hover:text-brand-500 transition-colors"
                          title={t("detail.open")}
                        >
                          {node.name || node.path}
                        </button>
                      )}
                      <div className="flex shrink-0 items-center gap-2 text-caption text-fg-subtle">
                        {node.updated_at ? (
                          <span title={t("detail.meta.updatedAt")}>
                            {formatDateTime(node.updated_at * 1000, locale)}
                          </span>
                        ) : null}
                        {node.is_dir ? null : <span>{formatBytes(node.size)}</span>}
                        {node.chunk_count ? (
                          <span>{t("chunks", { count: node.chunk_count })}</span>
                        ) : null}
                      </div>
                      <button
                        onClick={() => handleLocalDelete(node.path)}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded text-fg-subtle hover:text-danger transition-all"
                        title={t("action.delete")}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  {localHasMore && <div ref={localSentinelRef} aria-hidden className="h-px" />}
                </div>
              )
            ) : null}
          </div>
        )}
      </div>

      {detailPath && <KBFileDetailDrawer path={detailPath} onClose={() => setDetailPath(null)} />}
    </div>
  );
}
