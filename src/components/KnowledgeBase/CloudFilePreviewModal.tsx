import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, FileText, Loader2, Pencil, X } from "../../shared/ui/icons";
import { getStorageObjectContent, type StorageObject } from "../../api/storageApi";
import { ModalShell } from "../../shared/ui/ModalShell";
import type { FileEditorTab } from "../../stores/editorStore";
import { canPreview } from "../editor/constants";
import { EditorBody } from "../editor/EditorBody";
import { classifyFileKind } from "../editor/fileKind";
import { FileIcon } from "../fileIcons/FileIcon";
import { canDownloadAndOpen, downloadAndOpen } from "../../features/open-with/openCloudFile";
import { CLOUD_HOST_ACTION } from "../../features/open-with/cloudOpen";
import {
  cancelCloudOpenRequest,
  cloudOpenCached,
  cloudOpenErrorText,
} from "../../features/open-with/cloudOpenStore";
import { cloudErrorMessage } from "./cloudErrorMessage";
import { extension, imageMediaType, isHostPreviewKind, previewKind } from "./cloudPreviewKind";
/** text / image 仍经 IPC 取正文拼 Blob，上限不变。 */
const MAX_PREVIEW_BYTES = 50 * 1024 * 1024;
/** pdf / 视频 / 音频由宿主下载到缓存，上限与宿主 `cloud_open::MAX_FILE_BYTES` 一致。 */
const HOST_PREVIEW_MAX_BYTES = 200 * 1024 * 1024;

interface DownloadProgress {
  received: number;
  total: number;
}

function progressPercent(progress: DownloadProgress | null): number | null {
  if (!progress || progress.total <= 0) return null;
  return Math.min(100, Math.floor((progress.received * 100) / progress.total));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("invalid cloud file data"));
    reader.onerror = () => reject(reader.error ?? new Error("failed to read cloud file"));
    reader.readAsDataURL(blob);
  });
}

function fileExtension(name: string): string {
  const ext = extension(name);
  return ext ? ext.toUpperCase() : "—";
}

function formatFileSize(bytes: number, locale: string): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: value < 10 ? 2 : 1 }).format(value)} ${units[unit]}`;
}

function formatDate(value: string | null | undefined, locale: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function CloudFilePreviewModal({
  file,
  onClose,
}: {
  file: StorageObject;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation("kb");
  const kind = useMemo(() => previewKind(file), [file]);
  const virtualPath = useMemo(
    () => `cloud://${file.uuid}/${encodeURIComponent(file.name)}`,
    [file.name, file.uuid],
  );
  const fileKind = useMemo(() => classifyFileKind(file.name), [file.name]);
  const useEditorRenderer = fileKind === "text" || fileKind === "image";
  // pdf / 视频 / 音频不再经 IPC 拼 Blob：宿主下载到缓存后签发本地预览地址，页面只用它。
  const hostPreview = !useEditorRenderer && isHostPreviewKind(kind);
  const imageType = useMemo(
    () => imageMediaType({ name: file.name, mime_type: file.mime_type }),
    [file.mime_type, file.name],
  );
  const [loading, setLoading] = useState(kind !== "unsupported");
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const tooLarge = file.size_bytes > (hostPreview ? HOST_PREVIEW_MAX_BYTES : MAX_PREVIEW_BYTES);
  const locale = i18n.resolvedLanguage ?? i18n.language;

  useEffect(() => {
    if (kind === "unsupported" || tooLarge || !(hostPreview || useEditorRenderer)) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setText("");
    setDataUrl(null);
    setUrl(null);
    setProgress(null);
    if (hostPreview) {
      const requestId = crypto.randomUUID();
      let settled = false;
      void cloudOpenCached(
        { uuid: file.uuid },
        requestId,
        CLOUD_HOST_ACTION.PREVIEW,
        (received, total) => {
          if (!cancelled) setProgress({ received, total });
        },
      )
        .then((result) => {
          if (cancelled) return;
          if (result.previewUrl) setUrl(result.previewUrl);
          else setError(t("cloud.preview.failed"));
        })
        .catch((reason: unknown) => {
          if (!cancelled) setError(cloudOpenErrorText(reason) ?? cloudErrorMessage(t, reason));
        })
        .finally(() => {
          settled = true;
          if (!cancelled) setLoading(false);
        });
      return () => {
        cancelled = true;
        // 弹窗关掉时取消还没下完的下载；token 不用释放，宿主靠闲置过期回收。
        if (!settled) cancelCloudOpenRequest(requestId);
      };
    }
    void getStorageObjectContent(file.uuid)
      .then(async (blob) => {
        if (cancelled) return;
        if (fileKind === "image") {
          // 服务端存成 octet-stream 时 Blob 没有图片类型，按扩展名重新包一层。
          const value = await blobToDataUrl(new Blob([blob], { type: imageType }));
          if (!cancelled) setDataUrl(value);
        } else {
          const value = await blob.text();
          if (!cancelled) setText(value);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(cloudErrorMessage(t, reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [file.uuid, fileKind, hostPreview, imageType, kind, t, tooLarge, useEditorRenderer]);

  const percent = progressPercent(progress);

  const editorTab: FileEditorTab = {
    id: virtualPath,
    kind: "file",
    path: virtualPath,
    name: file.name,
    fileKind,
    loading,
    error,
    content: text,
    original: text,
    dirty: false,
    readOnly: true,
    saving: false,
    dataUrl,
    byteSize: file.size_bytes,
    // 云端预览自带 tooLarge 判断和下载链路，不走本地整文件读取的占位。
    oversized: false,
    modifiedMs: null,
    deferred: null,
  };

  const content = tooLarge ? (
    <div className="flex h-full items-center justify-center text-body text-fg-muted">
      {t("cloud.preview.tooLarge")}
    </div>
  ) : useEditorRenderer ? (
    <EditorBody
      tab={editorTab}
      preview={canPreview(virtualPath)}
      threadId={null}
      onChange={() => {}}
      onSave={() => {}}
      onSelectionCharsChange={() => {}}
    />
  ) : loading ? (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-fg-muted">
      <Loader2 size={24} className="animate-spin text-brand-500" />
      <span className="text-body">
        {percent === null
          ? t("cloud.preview.loading")
          : t("cloud.preview.loadingProgress", { percent })}
      </span>
    </div>
  ) : error ? (
    <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
      <span className="text-body font-medium text-danger">{t("cloud.preview.failed")}</span>
      <span className="max-w-lg break-all text-caption text-fg-muted">{error}</span>
    </div>
  ) : kind === "unsupported" ? (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-body text-fg-muted">
      {t("cloud.preview.unsupported")}
      {canDownloadAndOpen(file) ? (
        <button
          type="button"
          onClick={() => downloadAndOpen(file)}
          className="rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent hover:opacity-90"
        >
          {t("cloud.preview.downloadAndOpen")}
        </button>
      ) : null}
    </div>
  ) : kind === "video" && url ? (
    <video src={url} controls className="max-h-full max-w-full" />
  ) : kind === "audio" && url ? (
    <audio src={url} controls className="w-full max-w-xl" />
  ) : kind === "pdf" && url ? (
    <iframe src={url} title={file.name} className="h-full w-full border-0 bg-surface" />
  ) : null;

  return (
    <ModalShell
      title={
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-active">
            <FileIcon fileName={file.name} size={24} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="max-w-full truncate text-subtitle font-semibold text-fg">
                {file.name}
              </span>
              <span className="rounded-full bg-surface-active px-2 py-0.5 text-micro font-medium text-fg-secondary">
                {fileExtension(file.name)}
              </span>
            </div>
            <p className="mt-1 truncate text-caption font-normal text-fg-muted">
              {file.mime_type || t("cloud.preview.meta.unknownMime")}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-micro font-normal">
              <span className="rounded-full bg-surface-active px-2 py-0.5 text-fg-secondary">
                {formatFileSize(file.size_bytes, locale)}
              </span>
              <span className="rounded-full bg-surface-active px-2 py-0.5 text-fg-secondary">
                {file.visibility === "public"
                  ? t("cloud.visibility.public")
                  : t("cloud.visibility.private")}
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${
                  file.capabilities.read_only
                    ? "bg-warning-soft text-warning"
                    : "bg-success-soft text-success"
                }`}
              >
                {file.capabilities.read_only ? <Eye size={10} /> : <Pencil size={10} />}
                {file.capabilities.read_only
                  ? t("cloud.access.readOnly")
                  : t("cloud.access.writable")}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            aria-label={t("cloud.preview.close")}
            title={t("cloud.preview.close")}
          >
            <X size={16} />
          </button>
        </div>
      }
      onClose={onClose}
      maxWidthClass="max-w-[94vw]"
      cardClassName="mx-4 flex h-[680px] max-h-full w-[960px] flex-col overflow-hidden rounded-3xl bg-surface shadow-2xl"
      titleClassName="mb-0 bg-surface-elevated px-5 py-4"
    >
      <div className="flex min-h-0 flex-1">
        <aside className="w-64 shrink-0 bg-surface-elevated/70 px-4 py-4">
          <div className="mb-3 text-caption font-medium uppercase tracking-wide text-fg-subtle">
            {t("cloud.preview.meta.title")}
          </div>
          <dl className="space-y-4 text-caption">
            <div>
              <dt className="text-fg-subtle">{t("cloud.preview.meta.size")}</dt>
              <dd className="mt-1 text-fg-secondary">{formatFileSize(file.size_bytes, locale)}</dd>
            </div>
            <div>
              <dt className="text-fg-subtle">{t("cloud.preview.meta.mime")}</dt>
              <dd className="mt-1 break-all text-fg-secondary">
                {file.mime_type || t("cloud.preview.meta.unknownMime")}
              </dd>
            </div>
            <div>
              <dt className="text-fg-subtle">{t("cloud.preview.meta.createdAt")}</dt>
              <dd className="mt-1 text-fg-secondary">{formatDate(file.created_at, locale)}</dd>
            </div>
            <div>
              <dt className="text-fg-subtle">{t("cloud.preview.meta.updatedAt")}</dt>
              <dd className="mt-1 text-fg-secondary">{formatDate(file.updated_at, locale)}</dd>
            </div>
            <div>
              <dt className="text-fg-subtle">{t("cloud.preview.meta.createdBy")}</dt>
              <dd
                className="mt-1 break-all text-fg-secondary"
                title={file.created_by?.user_uuid ?? file.created_by_user_uuid ?? undefined}
              >
                {file.created_by?.display_name || file.created_by_user_uuid || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-fg-subtle">{t("cloud.preview.meta.uuid")}</dt>
              <dd className="mt-1 break-all font-mono text-micro text-fg-secondary">{file.uuid}</dd>
            </div>
          </dl>
        </aside>
        <section className="flex min-w-0 flex-1 flex-col bg-surface">
          <div className="flex items-center gap-2 bg-surface-elevated px-4 py-2">
            <FileText size={14} className="shrink-0 text-fg-subtle" />
            <span className="min-w-0 flex-1 truncate text-caption text-fg-secondary">
              {t("cloud.preview.content")}
            </span>
            <span className="text-micro text-fg-subtle">
              {useEditorRenderer
                ? t("cloud.preview.renderer.editor")
                : t("cloud.preview.renderer.media")}
            </span>
          </div>
          <div
            className={`min-h-0 flex-1 overflow-hidden ${
              useEditorRenderer ? "" : "flex items-center justify-center"
            }`}
          >
            {content}
          </div>
        </section>
      </div>
    </ModalShell>
  );
}
