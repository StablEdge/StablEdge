import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, FileText, Layers, Loader2, X } from "../../shared/ui/icons";
import { sidecarApiCall, type SidecarGet } from "./kbApi";
import { SidecarNotReadyError } from "../../platform/sidecar";
import { formatBytes } from "../../shared/format/bytes";
import { formatDateTime, getLocale } from "../../i18n";
import { logger } from "../../platform/log";
import { useOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";

type KBFileDetail = SidecarGet<"/api/v1/kb/detail/{path}">;

/**
 * 本地知识库文件的**只读**详情抽屉。
 *
 * 在此之前列表行没有任何点击行为，而后端 `/api/v1/kb/file/{path}/chunks`
 * 早已实现却从未被调用——分块、全文、入库时间全都取不到。这里一次性拉
 * `/api/v1/kb/detail/{path}`（元信息 + 分块 + 拼回的全文），避免四次往返。
 *
 * **为什么只读**：知识库不保存原始文件，只存抽取后的文本分块；就地编辑正文
 * 会让库里内容与用户磁盘上的源文件永久分叉，而用户以为自己改的是源文件。
 * 修改内容的正路是重新上传覆盖（同名上传会整体替换分块并保留首次入库时间），
 * 抽屉底部会把这一点说清楚，而不是给一个改了也不知道改到哪去的编辑框。
 */
export function KBFileDetailDrawer({ path, onClose }: { path: string; onClose: () => void }) {
  const { t } = useTranslation("kb");
  const locale = getLocale();
  const [detail, setDetail] = useState<KBFileDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"text" | "chunks">("text");
  // 全屏抽屉：挂着就让内置浏览器让位。
  useOverlayBrowserAvoidance(true);

  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    setError(null);
    (async () => {
      try {
        // `path` 以 `/` 开头，而路由形状是 `/api/v1/kb/detail/{path}`，
        // 拼接时去掉前导斜杠避免出现 `//`。路径段逐段编码：文件名可能含
        // 空格 / `#` / `?`，不编码会把 query 边界弄错。
        const encoded = path.replace(/^\//, "").split("/").map(encodeURIComponent).join("/");
        const data = await sidecarApiCall<KBFileDetail>(`/api/v1/kb/detail/${encoded}`);
        if (!cancelled) setDetail(data);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof SidecarNotReadyError) {
          logger.warn("[KBFileDetailDrawer] sidecar not ready");
          return;
        }
        logger.error("[KBFileDetailDrawer] detail failed:", e);
        setError(String(e instanceof Error ? e.message : e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path]);

  const node = detail?.node;

  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true">
      <div
        className="absolute inset-0 bg-scrim-soft/50"
        onClick={onClose}
        aria-label={t("detail.close")}
      />
      <div className="relative flex h-full w-full max-w-xl flex-col border-l border-line-subtle bg-surface-panel shadow-xl">
        <div className="flex items-start gap-2 border-b border-line-subtle p-4">
          <FileText size={16} className="mt-0.5 shrink-0 text-info" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-body font-medium text-fg-secondary">
              {node?.name || path}
            </div>
            <div className="truncate text-caption text-fg-subtle">{path}</div>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-fg-subtle transition-colors hover:text-fg-secondary"
            title={t("detail.close")}
          >
            <X size={16} />
          </button>
        </div>

        {error && (
          <div className="flex items-start gap-2 border-b border-danger/30 bg-danger-soft px-4 py-2.5 text-caption text-danger">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span className="min-w-0 break-all">{error}</span>
          </div>
        )}

        {!detail && !error ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 size={22} className="animate-spin text-brand-500" />
          </div>
        ) : detail ? (
          <>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-b border-line-subtle p-4 text-caption">
              <MetaRow label={t("detail.meta.size")} value={formatBytes(node?.size ?? 0)} />
              <MetaRow
                label={t("detail.meta.type")}
                value={node?.file_type || t("detail.meta.typeUnknown")}
              />
              <MetaRow
                label={t("detail.meta.createdAt")}
                value={formatEpoch(node?.created_at, locale)}
              />
              <MetaRow
                label={t("detail.meta.updatedAt")}
                value={formatEpoch(node?.updated_at, locale)}
              />
              <MetaRow label={t("detail.meta.chunks")} value={String(detail.chunks.length)} />
              <MetaRow label={t("detail.meta.tokenizer")} value={detail.tokenizer} />
            </dl>

            <div className="flex gap-2 border-b border-line-subtle px-4 py-2">
              {(["text", "chunks"] as const).map((key) => (
                <button
                  key={key}
                  onClick={() => setTab(key)}
                  className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-caption transition-colors ${
                    tab === key
                      ? "bg-brand-500 text-on-accent"
                      : "bg-surface-tint text-fg-muted hover:bg-surface-tint-hover"
                  }`}
                >
                  {key === "text" ? <FileText size={12} /> : <Layers size={12} />}
                  {key === "text"
                    ? t("detail.tab.text")
                    : t("detail.tab.chunks", { count: detail.chunks.length })}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {tab === "text" ? (
                <pre className="whitespace-pre-wrap break-words text-caption text-fg-muted">
                  {detail.text || t("detail.emptyText")}
                </pre>
              ) : (
                <div className="space-y-3">
                  {detail.chunks.map((chunk) => (
                    <div key={chunk.chunk_id} className="rounded-lg border border-line-subtle p-3">
                      <div className="mb-1.5 flex items-center gap-2 text-caption text-fg-subtle">
                        <span className="font-medium text-fg-muted">#{chunk.chunk_index}</span>
                        <span>
                          {t("search.lineRange", {
                            start: chunk.start_line,
                            end: chunk.end_line,
                          })}
                        </span>
                        <span className="ml-auto">
                          {t("detail.tokens", { count: chunk.token_count })}
                        </span>
                      </div>
                      <pre className="whitespace-pre-wrap break-words text-caption text-fg-muted">
                        {chunk.content}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="border-t border-line-subtle px-4 py-2.5 text-caption text-fg-subtle">
              {t("detail.readOnlyHint")}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-fg-subtle">{label}</dt>
      <dd className="truncate text-fg-muted">{value}</dd>
    </div>
  );
}

/**
 * epoch **秒** → 本地化时间串。
 *
 * sidecar 用秒而不是毫秒（见 `TREE_SCHEMA` 注释），乘 1000 是必须的；`0`
 * 表示"迁移前入库、真实时间未知"，显示占位符而不是 1970-01-01。
 */
function formatEpoch(seconds: number | undefined, locale: ReturnType<typeof getLocale>): string {
  if (!seconds) return "—";
  return formatDateTime(seconds * 1000, locale);
}
