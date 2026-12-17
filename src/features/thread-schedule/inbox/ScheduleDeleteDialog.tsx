/**
 * 删除定时的确认框：删除连同运行记录一起删、不可恢复，所以不论状态都先确认一次。
 * 生效中 / 已暂停的提示「会先停止」；对话里的消息不受影响。
 */
import { useTranslation } from "react-i18next";
import type { ThreadScheduleDto } from "../../../generated/commands";
import { PreviewConfirmDialog } from "../../../shared/ui/PreviewConfirmDialog";
import { SCHEDULE_I18N_NS, SCHEDULE_STATUS } from "./constants";

export interface ScheduleDeleteDialogProps {
  item: ThreadScheduleDto;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ScheduleDeleteDialog({ item, onCancel, onConfirm }: ScheduleDeleteDialogProps) {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const live = item.status !== SCHEDULE_STATUS.CANCELLED;
  return (
    <PreviewConfirmDialog
      title={t("threadSchedule.delete.title")}
      cancelLabel={t("threadSchedule.delete.keep")}
      confirmLabel={t("threadSchedule.delete.confirm")}
      danger
      framedBody={false}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      <p className="text-body text-fg-secondary">
        {t(live ? "threadSchedule.delete.bodyLive" : "threadSchedule.delete.bodyEnded", {
          title: item.title,
        })}
      </p>
    </PreviewConfirmDialog>
  );
}
