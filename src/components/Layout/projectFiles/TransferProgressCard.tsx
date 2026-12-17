import { CheckCircle2, Loader2, X, XCircle } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import {
  transferBytesLabel,
  transferPercent,
  type CompositeTransferView,
} from "./useCompositeFileTransfer";

export function TransferProgressCard({
  transfer,
  onDismiss,
}: {
  transfer: CompositeTransferView;
  onDismiss: () => void;
}) {
  const { t } = useTranslation("workspace");
  const percent = transferPercent(transfer);
  const done = transfer.phase === "completed";
  const failed = transfer.phase === "failed";
  const currentName = transfer.current_path?.split(/[\\/]/).filter(Boolean).pop();

  return (
    <div className="absolute bottom-2 left-2 right-2 z-30 rounded-lg border border-line bg-surface-elevated p-3 shadow-lg">
      <div className="flex items-center gap-2">
        {done ? (
          <CheckCircle2 size={15} className="shrink-0 text-success" />
        ) : failed ? (
          <XCircle size={15} className="shrink-0 text-danger" />
        ) : (
          <Loader2 size={15} className="shrink-0 animate-spin text-info" />
        )}
        <span className="min-w-0 flex-1 truncate text-body font-medium text-fg">
          {t(
            done
              ? "files.transfer.completed"
              : failed
                ? "files.transfer.failed"
                : transfer.phase === "scanning"
                  ? "files.transfer.scanning"
                  : "files.transfer.transferring",
          )}
        </span>
        <span className="text-caption tabular-nums text-fg-muted">
          {transfer.phase === "scanning" ? "…" : `${percent}%`}
        </span>
        {(done || failed) && (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded p-0.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
            aria-label={t("files.transfer.dismiss")}
          >
            <X size={13} />
          </button>
        )}
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-hover">
        <div
          className={`h-full rounded-full transition-[width] ${
            failed ? "bg-danger" : done ? "bg-success" : "bg-info"
          }`}
          style={{ width: transfer.phase === "scanning" ? "8%" : `${percent}%` }}
        />
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2 text-micro text-fg-muted">
        <span className="truncate" title={transfer.current_path ?? undefined}>
          {failed
            ? transfer.error
            : (currentName ??
              t("files.transfer.fileCount", {
                done: transfer.transferred_files,
                total: transfer.total_files,
              }))}
        </span>
        <span className="shrink-0 tabular-nums">{transferBytesLabel(transfer)}</span>
      </div>
    </div>
  );
}
