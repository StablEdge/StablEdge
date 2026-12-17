import { Activity, MonitorCheck } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { WorkerAuditRecord } from "../../platform/pluginWorkers";
import { STUDIO_PREVIEW_CONFIRM_ROWS_KEPT } from "../plugin-studio/studioPreviewConstants";
import { StudioPreviewConfirmRecords } from "./StudioPreviewConfirmRecords";
import { WorkerAuditList } from "./WorkerAuditList";

export { listStudioPreviewConfirmations } from "./StudioPreviewConfirmRecords";

const SECTION_TITLE_CLASS = "flex items-center gap-2 text-caption font-medium text-fg-secondary";
const ICON_SIZE = 14;

export interface WorkerAuditSectionProps {
  audits: WorkerAuditRecord[];
  /** 插件创建模式预览前的本电脑模式确认记录。 */
  confirmations: WorkerAuditRecord[];
}

/** Worker 管理页底部的两块记录：近期调用审计，与预览确认记录。 */
export function WorkerAuditSection({ audits, confirmations }: WorkerAuditSectionProps) {
  const { t } = useTranslation("workspace");
  return (
    <>
      <div className="space-y-2">
        <h3 className={SECTION_TITLE_CLASS}>
          <Activity size={ICON_SIZE} /> {t("pluginWorkers.audit.title")}
        </h3>
        <WorkerAuditList audits={audits} />
      </div>
      <div className="space-y-2">
        <h3 className={SECTION_TITLE_CLASS}>
          <MonitorCheck size={ICON_SIZE} /> {t("pluginWorkers.previewConfirm.title")}
        </h3>
        <p className="text-caption text-fg-muted">
          {t("pluginWorkers.previewConfirm.hint", { rows: STUDIO_PREVIEW_CONFIRM_ROWS_KEPT })}
        </p>
        <StudioPreviewConfirmRecords records={confirmations} />
      </div>
    </>
  );
}
