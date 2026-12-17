/**
 * 定时行悬停浮出的操作，只有图标（用户 11-23）：打开对话、暂停 / 恢复、取消定时、删除（危险色）。
 * 生效中的可暂停、已暂停的可恢复（一步完成，随时能改回来）；取消要两步：先点图标，再点红字「确认取消」，
 * 移开焦点就作罢；已取消的不再给暂停 / 恢复和取消。删除任何状态都有，弹确认框后连同运行记录一起删。
 */
import { CircleStop, MessageSquare, Pause, Play, Trash2 } from "../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ThreadScheduleDto } from "../../../generated/commands";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { SCHEDULE_I18N_NS, SCHEDULE_STATUS } from "./constants";
import { ROW_ACTIONS_CLASS, ROW_ICON_SIZE } from "./listLayout";
import { RowIconButton } from "./RowIconButton";
import { ScheduleDeleteDialog } from "./ScheduleDeleteDialog";

export interface ScheduleRowActionHandlers {
  onOpenThread: (threadId: string) => void;
  /** `paused` 是要切到的状态：true = 暂停，false = 恢复。 */
  onSetPaused: (id: string, paused: boolean) => void;
  onCancel: (id: string) => void;
  /** 已在确认框里确认过。 */
  onDelete: (id: string) => void;
}

export function ScheduleRowActions({
  item,
  onOpenThread,
  onSetPaused,
  onCancel,
  onDelete,
}: ScheduleRowActionHandlers & { item: ThreadScheduleDto }) {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const cancellable = item.status !== SCHEDULE_STATUS.CANCELLED;
  const paused = item.status === SCHEDULE_STATUS.PAUSED;
  const PauseIcon = paused ? Play : Pause;

  return (
    <div className={ROW_ACTIONS_CLASS}>
      <RowIconButton
        label={t("threadSchedule.action.openSource")}
        icon={<MessageSquare size={ROW_ICON_SIZE} aria-hidden />}
        onClick={() => onOpenThread(item.thread_id)}
      />
      {cancellable ? (
        <RowIconButton
          label={t(paused ? "threadSchedule.action.resume" : "threadSchedule.action.pause")}
          icon={<PauseIcon size={ROW_ICON_SIZE} aria-hidden />}
          onClick={() => onSetPaused(item.id, !paused)}
        />
      ) : null}
      {cancellable && !confirming ? (
        <RowIconButton
          label={t("threadSchedule.action.cancel")}
          icon={<CircleStop size={ROW_ICON_SIZE} aria-hidden />}
          onClick={() => setConfirming(true)}
        />
      ) : null}
      {cancellable && confirming ? (
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.DANGER}
          autoFocus
          onClick={() => {
            setConfirming(false);
            onCancel(item.id);
          }}
          onBlur={() => setConfirming(false)}
        >
          {t("threadSchedule.action.cancelConfirm")}
        </ActionButton>
      ) : null}
      <RowIconButton
        danger
        label={t("threadSchedule.action.delete")}
        icon={<Trash2 size={ROW_ICON_SIZE} aria-hidden />}
        onClick={() => setDeleting(true)}
      />
      {deleting ? (
        <ScheduleDeleteDialog
          item={item}
          onCancel={() => setDeleting(false)}
          onConfirm={() => {
            setDeleting(false);
            onDelete(item.id);
          }}
        />
      ) : null}
    </div>
  );
}
