import { useEffect } from "react";
import { FileText, X } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  FILE_PREVIEW_REFRESH_MS,
  fileHitSummary,
  fileKey,
  fileLabel,
  filePath,
  formatBytes,
  type FocusFileTarget,
} from "../focusFiles";
import { useFocusFileStore, type FocusFileWatch } from "../focusFileStore";

/**
 * 专注栏里的一个日志文件：缩略图是最后几行，开着时每 `FILE_PREVIEW_REFRESH_MS` 刷一次。
 * 专注中右上角显示每秒行数；命中过、连接断了或盯梢停了都是红框，悬停看原因。
 */
export function FocusFileTile({
  target,
  tileClass,
  active,
  watch,
  onRemove,
}: {
  target: FocusFileTarget;
  tileClass: string;
  active: boolean;
  watch: FocusFileWatch | null;
  onRemove: () => void;
}) {
  const { t } = useTranslation("chat");
  const key = fileKey(target.source);
  const preview = useFocusFileStore((s) => s.previews[key]);
  const refreshPreview = useFocusFileStore((s) => s.refreshPreview);
  const stopped = watch?.stopped ?? null;
  const status = watch?.status ?? null;
  const degraded = status && status.state !== "live" ? status : null;

  useEffect(() => {
    if (stopped) return;
    void refreshPreview(target);
    const timer = window.setInterval(() => void refreshPreview(target), FILE_PREVIEW_REFRESH_MS);
    return () => window.clearInterval(timer);
    // `target` 每次渲染都是新对象，按文件键刷新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopped, key, refreshPreview]);

  const label = fileLabel(target, t);
  const hit = watch?.lastHit ?? null;
  const brokenLabel = stopped
    ? t(`focus.watch.stopped.${stopped.reason}`)
    : degraded
      ? t(`focus.file.state.${degraded.state}`)
      : null;
  const title = [
    stopped?.message ?? degraded?.message ?? filePath(target),
    hit ? t("focus.terminal.lastHit", { name: label, reason: fileHitSummary(hit, t) }) : null,
    status && status.skippedBytes > 0
      ? t("focus.file.skipped", { size: formatBytes(status.skippedBytes) })
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <div
      title={title}
      className={`group ${tileClass} ${brokenLabel || hit ? "border-2 border-danger" : "border-line"}`}
    >
      <div className="relative min-h-0 flex-1 overflow-hidden bg-surface-active">
        {preview && !stopped ? (
          <pre className="h-full overflow-hidden whitespace-pre px-1 py-0.5 font-mono text-micro leading-tight text-fg-secondary">
            {preview}
          </pre>
        ) : (
          !brokenLabel && (
            <span className="flex h-full items-center justify-center">
              <FileText size={14} className="text-fg-subtle" />
            </span>
          )
        )}
        {active && status && !brokenLabel && (
          <span className="absolute right-0.5 top-0.5 rounded bg-scrim-soft px-1 text-micro text-on-scrim">
            {t("focus.file.rate", { count: status.linesPerSec })}
          </span>
        )}
        {brokenLabel && (
          <div className="absolute inset-0 flex items-center justify-center gap-1 bg-danger/80 text-on-accent">
            <X size={18} strokeWidth={3} className="shrink-0" />
            <span className="text-micro font-semibold">{brokenLabel}</span>
          </div>
        )}
      </div>
      <div
        className={`flex items-center gap-1 px-1.5 py-0.5 text-micro ${
          brokenLabel ? "bg-danger/10 text-danger" : "text-fg-muted"
        }`}
      >
        {active && (
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${brokenLabel || hit ? "bg-danger" : "bg-success"}`}
          />
        )}
        <FileText size={10} className="shrink-0" />
        <span className="truncate">{label}</span>
      </div>
      {!active && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={t("focus.bar.removeTarget")}
          className="absolute right-0.5 top-0.5 rounded-full bg-scrim-soft p-0.5 text-on-scrim opacity-0 transition-opacity group-hover:opacity-100"
        >
          <X size={10} />
        </button>
      )}
    </div>
  );
}
