/**
 * `schedule_create` 的确认卡（设计稿 schedule-card-slim 修后版，用户 12-01 定）：
 * 卡头「登记定时任务」弱化、任务标题做主角；一行时间（悬停看接下来几次 / 距现在 / 时区）；
 * 要做的事三行截断可展开；去处、无人值守权限两个紧凑下拉（Agent 建议档标 ✦），
 * 硬例外与「应用需保持运行」收进行尾「ⓘ 部分操作需你回来处理」的悬停浮层。
 *
 * 卡上的改动经审批 `edits` 回写（`setApprovalEdit`，提交时由 hitlActions 取走）：只记与 sidecar
 * 给的当前值不同的字段，改回原值就撤掉；sidecar 按白名单与词表再校验。
 */
import { useState } from "react";
import { CalendarClock, MessageSquare, Shield, SquarePlus } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { RemotePermission } from "../../generated/commands";
import { setApprovalEdit } from "../chat/approval-edits/approvalEdits";
import { DecisionCard, useApprovalDeadlineChip, type ApprovalTiming } from "../chat/decision-card";
import {
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../chat/surface/chatSurfaceStyles";
import {
  SCHEDULE_EDIT_FIELD,
  SCHEDULE_TARGET,
  type ScheduleEditField,
  type ScheduleTarget,
} from "./constants";
import type { ScheduleCard } from "./scheduleCard";
import { SCHEDULE_CARD_ICON_SIZE, SCHEDULE_CTRL_ROW_CLASS } from "./scheduleCardStyles";
import { PROFILE_DESC_KEY, PROFILE_LABEL_KEY, TARGET_LABEL_KEY } from "./scheduleCardText";
import { HardExceptionHint, SchedulePrompt, ScheduleWhenLine } from "./ScheduleConfirmParts";
import { ScheduleOptionSelect, type ScheduleSelectOption } from "./ScheduleOptionSelect";

const ICON_CLASS = "shrink-0 text-fg-muted";

export interface ScheduleConfirmCardProps {
  card: ScheduleCard;
  /** 卡上的改动记到哪张审批上（见 `approvalEdits`）。 */
  approvalId: string;
  /** 限时：剩余秒数（不限时为 null）与「此类不限时」开关的类别。 */
  timing: ApprovalTiming;
  onDecide: (approved: boolean) => void;
}

/** 卡上可改的一项：值变了就记改动，改回原值就撤掉。 */
function useEditableField<T extends string>(
  approvalId: string,
  field: ScheduleEditField,
  initial: T,
) {
  const [value, setValue] = useState<T>(initial);
  const change = (next: T) => {
    setValue(next);
    setApprovalEdit(approvalId, field, next === initial ? null : next);
  };
  return [value, change] as const;
}

export function ScheduleConfirmCard({
  card,
  approvalId,
  timing,
  onDecide,
}: ScheduleConfirmCardProps) {
  const { t } = useTranslation("chat");
  const [profile, changeProfile] = useEditableField(
    approvalId,
    SCHEDULE_EDIT_FIELD.PROFILE,
    card.permission_profile,
  );
  const [target, changeTarget] = useEditableField(
    approvalId,
    SCHEDULE_EDIT_FIELD.TARGET,
    card.target,
  );
  const profileEditable = card.editable_fields.includes(SCHEDULE_EDIT_FIELD.PROFILE);
  const targetEditable =
    card.editable_fields.includes(SCHEDULE_EDIT_FIELD.TARGET) && card.target_options.length > 1;
  const profileOptions: ScheduleSelectOption<RemotePermission>[] =
    card.permission_profile_options.map((value) => ({
      value,
      label: t(PROFILE_LABEL_KEY[value]),
      description: t(PROFILE_DESC_KEY[value]),
    }));
  const targetOptions: ScheduleSelectOption<ScheduleTarget>[] = card.target_options.map(
    (value) => ({ value, label: t(TARGET_LABEL_KEY[value]) }),
  );
  const TargetIcon = target === SCHEDULE_TARGET.NEW_THREAD ? SquarePlus : MessageSquare;
  const chip = useApprovalDeadlineChip(timing);
  return (
    <DecisionCard
      testId="schedule-confirm-card"
      icon={<CalendarClock size={CHAT_BLOCK_ICON_SIZE} />}
      title={t("thread_schedule.confirm.title")}
      summary={card.title}
      summaryProminent
      status="waiting"
      deadline={chip}
      timeoutCategory={timing.category}
      actions={
        <>
          <button
            type="button"
            data-testid="schedule-confirm-approve"
            onClick={() => onDecide(true)}
            className={CHAT_BUTTON_PRIMARY_CLASS}
          >
            {t("thread_schedule.confirm.approve")}
          </button>
          <button
            type="button"
            data-testid="schedule-confirm-deny"
            onClick={() => onDecide(false)}
            className={CHAT_BUTTON_GHOST_CLASS}
          >
            {t("thread_schedule.confirm.deny")}
          </button>
        </>
      }
    >
      <ScheduleWhenLine card={card} nowMs={Date.now()} />
      <SchedulePrompt prompt={card.prompt} />
      <div className={SCHEDULE_CTRL_ROW_CLASS}>
        <ScheduleOptionSelect
          label={t("thread_schedule.confirm.target")}
          value={target}
          options={targetOptions}
          onChange={changeTarget}
          disabled={!targetEditable}
          icon={<TargetIcon size={SCHEDULE_CARD_ICON_SIZE} className={ICON_CLASS} />}
          testId="schedule-confirm-target"
        />
        <ScheduleOptionSelect
          label={t("thread_schedule.confirm.profile")}
          value={profile}
          options={profileOptions}
          onChange={changeProfile}
          disabled={!profileEditable}
          suggested={card.permission_profile_suggested ? card.permission_profile : undefined}
          icon={<Shield size={SCHEDULE_CARD_ICON_SIZE} className={ICON_CLASS} />}
          testId="schedule-confirm-profile"
        />
        <HardExceptionHint card={card} />
      </div>
    </DecisionCard>
  );
}
