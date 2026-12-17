import { useTranslation } from "react-i18next";
import { listWorkerAudits, type WorkerAuditRecord } from "../../platform/pluginWorkers";
import {
  STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
  STUDIO_PREVIEW_CONFIRM_ROWS_KEPT,
  STUDIO_PREVIEW_CONFIRM_STATUS,
  STUDIO_PREVIEW_PC_CONTROL_WINDOW_MINUTES,
  WORKER_AUDIT_LAYER,
} from "../plugin-studio/studioPreviewConstants";
import { EmptyState } from "./PluginWorkerUi";

/** 缺少字段时的占位（与审计列表一致）。 */
const EMPTY_FIELD = "—";

/**
 * 插件创建模式预览前勾选「本电脑模式」的确认记录：宿主每接受一个 Worker 写一行，挂在确认
 * 专用保留 id 名下、层级为 `studio_preview_confirm`，最多保留 {@link STUDIO_PREVIEW_CONFIRM_ROWS_KEPT}
 * 行。行里只有时间、Worker、预览包版本，以及确认时「控制电脑」最近有没有调用（看不出是哪个工程）。
 */
export async function listStudioPreviewConfirmations(): Promise<WorkerAuditRecord[]> {
  const rows = await listWorkerAudits(
    STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
    STUDIO_PREVIEW_CONFIRM_ROWS_KEPT,
  );
  return rows.filter((row) => row.layer === WORKER_AUDIT_LAYER.STUDIO_PREVIEW_CONFIRM);
}

export function StudioPreviewConfirmRecords({ records }: { records: WorkerAuditRecord[] }) {
  const { t } = useTranslation("workspace");
  const pcControlWindow = { minutes: STUDIO_PREVIEW_PC_CONTROL_WINDOW_MINUTES };

  if (records.length === 0) {
    return <EmptyState text={t("pluginWorkers.previewConfirm.empty")} />;
  }

  return (
    <div className="max-h-72 overflow-auto rounded-xl border border-line">
      <ul className="divide-y divide-line">
        {records.map((record) => {
          const pcControlActive =
            record.status === STUDIO_PREVIEW_CONFIRM_STATUS.ALLOWED_PC_CONTROL_ACTIVE;
          return (
            <li
              key={record.audit_id}
              className="grid gap-1 p-3 text-caption md:grid-cols-[1fr,auto]"
            >
              <div className="min-w-0">
                <div className="truncate text-fg">
                  {t("pluginWorkers.previewConfirm.row", {
                    worker: record.worker_id ?? EMPTY_FIELD,
                    version: record.plugin_version ?? EMPTY_FIELD,
                  })}
                </div>
                <div className={pcControlActive ? "text-warning" : "text-fg-muted"}>
                  {pcControlActive
                    ? t("pluginWorkers.previewConfirm.pcControlActive", pcControlWindow)
                    : t("pluginWorkers.previewConfirm.pcControlIdle", pcControlWindow)}
                </div>
              </div>
              <div className="text-micro text-fg-muted">
                {new Date(record.created_at).toLocaleString()}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
