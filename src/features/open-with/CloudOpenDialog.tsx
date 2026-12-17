import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckSquare, CloudDownload, Square } from "../../shared/ui/icons";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { formatBytes } from "../../shared/format/bytes";
import {
  cancelCloudOpen,
  confirmCloudOpen,
  useCloudOpenStore,
  type CloudOpenJob,
} from "./cloudOpenStore";

const PERCENT = 100;
const SECONDARY_BUTTON_CLASS =
  "rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg";
const PRIMARY_BUTTON_CLASS =
  "rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent transition-opacity hover:opacity-90";

function progressPercent(job: CloudOpenJob): number {
  if (job.totalBytes <= 0) return 0;
  return Math.min(PERCENT, Math.round((job.receivedBytes / job.totalBytes) * PERCENT));
}

/** 全局唯一的云盘「下载到本机后打开」对话框；没有任务时不渲染。 */
export function CloudOpenDialog() {
  const job = useCloudOpenStore((s) => s.job);
  if (!job) return null;
  return <CloudOpenDialogBody key={job.requestId} job={job} />;
}

function CloudOpenDialogBody({ job }: { job: CloudOpenJob }) {
  const { t } = useTranslation("common");
  const [dontAsk, setDontAsk] = useState(false);
  const downloading = job.phase === "downloading";
  const percent = progressPercent(job);

  return (
    <AppModal variant="compact" onClose={cancelCloudOpen} onLightDismiss={() => {}}>
      <AppModalHeader
        title={t("cloudOpen.title", { name: job.file.name })}
        icon={<CloudDownload size={16} className="text-brand-500" />}
        closeLabel={t("cloudOpen.cancel")}
      />
      <AppModalBody>
        {job.phase === "confirm" ? (
          <p className="text-body text-fg-secondary">{t("cloudOpen.localCopyNotice")}</p>
        ) : job.phase === "failed" ? (
          <p role="alert" className="break-all text-body text-danger">
            {job.error ?? t("cloudOpen.failed")}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={PERCENT}
              aria-valuenow={percent}
              aria-label={t("cloudOpen.downloading")}
              className="h-1.5 w-full overflow-hidden rounded-full bg-surface-active"
            >
              <div
                className="h-full bg-brand-500 transition-[width]"
                style={{ width: `${percent}%` }}
              />
            </div>
            <span className="text-caption text-fg-muted">
              {t("cloudOpen.progress", {
                received: formatBytes(job.receivedBytes),
                total: formatBytes(job.totalBytes),
              })}
            </span>
          </div>
        )}
      </AppModalBody>
      <AppModalFooter align={job.phase === "confirm" ? "between" : "end"}>
        {job.phase === "confirm" ? (
          <>
            <button
              type="button"
              role="checkbox"
              aria-checked={dontAsk}
              onClick={() => setDontAsk((v) => !v)}
              className="flex items-center gap-2 text-caption text-fg-secondary hover:text-fg"
            >
              {dontAsk ? <CheckSquare size={14} /> : <Square size={14} />}
              {t("cloudOpen.dontAskAgain")}
            </button>
            <div className="flex gap-2">
              <button type="button" onClick={cancelCloudOpen} className={SECONDARY_BUTTON_CLASS}>
                {t("cloudOpen.cancel")}
              </button>
              <button
                type="button"
                onClick={() => confirmCloudOpen(dontAsk)}
                className={PRIMARY_BUTTON_CLASS}
              >
                {t("cloudOpen.confirm")}
              </button>
            </div>
          </>
        ) : (
          <button type="button" onClick={cancelCloudOpen} className={SECONDARY_BUTTON_CLASS}>
            {t(downloading ? "cloudOpen.cancel" : "cloudOpen.close")}
          </button>
        )}
      </AppModalFooter>
    </AppModal>
  );
}
