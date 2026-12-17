/**
 * 负责人面板的触发 chip：类别图标（Agent 用机器人，我自己 / 同事用人像）+ 当前负责人 + 下拉箭头。
 * 无障碍名是「负责 + 当前值」，与旧弹出层的 chip 一致，行内 / 看板按它找得到。
 * 负责的同事已离开企业时名字照常显示，后面加「已离开企业」小字（稿里没画，自定）。
 * 我派给同事的，同一位置、同一样式写派任务的状态：「待接受」「{{name}} 已拒绝」（用户 11-16 定，见
 * `colleague/assignerStatus` 的 `sentChipNote`）；两样都有时只写「已离开企业」。
 */
import { Bot, ChevronDown, User } from "../../../shared/ui/icons";
import type { TFunction } from "i18next";
import type { Ref } from "react";
import { useTranslation } from "react-i18next";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import type { AssigneeValue } from "../assigneeValue";
import type { AssigneeChipNote } from "../colleague/assignerStatus";
import { ISSUE_I18N_NS } from "../constants";
import { CHIP_KEY_CLASS, CHIP_VALUE_CLASS } from "./constants";
import {
  ASSIGNEE_PANEL_REUSED_KEY,
  ASSIGNEE_PANEL_TEST_ID,
  PANEL_CARET_SIZE,
  PANEL_ICON_SIZE,
} from "./panelConstants";
import { PANEL_CHIP_CLASS, PANEL_CHIP_ICON_CLASS, PANEL_LEFT_TAG_CLASS } from "./panelStyles";

type PanelThreadTitle = { id: string; title: string };

function chipValueText(
  value: AssigneeValue,
  threads: readonly PanelThreadTitle[],
  t: TFunction<"pages">,
): string {
  if (value.colleague) return value.colleague.display;
  if (value.assignee === "self") return t(ASSIGNEE_PANEL_REUSED_KEY.self);
  if (value.assignee === "newThread") return t(ASSIGNEE_PANEL_REUSED_KEY.newThreadValue);
  const thread = threads.find((candidate) => candidate.id === value.assigneeThread);
  return thread ? resolveThreadDisplayTitle(thread.title) : t(ASSIGNEE_PANEL_REUSED_KEY.pickThread);
}

export interface AssigneeChipProps {
  chipRef: Ref<HTMLButtonElement>;
  /** 浮层给的触发器属性（点击开关、无障碍关联等），原样铺到按钮上。 */
  referenceProps: Record<string, unknown>;
  value: AssigneeValue;
  threads: readonly PanelThreadTitle[];
  open: boolean;
  disabled: boolean;
  showLabel: boolean;
  /** 当前负责的同事已离开企业。 */
  colleagueLeft: boolean;
  /** 名字后面的派任务小字（待接受 / 已拒绝）。 */
  chipNote?: AssigneeChipNote | null;
}

export function AssigneeChip({
  chipRef,
  referenceProps,
  value,
  threads,
  open,
  disabled,
  showLabel,
  colleagueLeft,
  chipNote = null,
}: AssigneeChipProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const label = t(ASSIGNEE_PANEL_REUSED_KEY.chipLabel);
  const isAgent = !value.colleague && value.assignee !== "self";
  const Icon = isAgent ? Bot : User;
  const valueText = chipValueText(value, threads, t);
  const leftText =
    colleagueLeft && value.colleague ? t(ASSIGNEE_PANEL_REUSED_KEY.colleagueLeft) : "";
  const noteText = !leftText && chipNote ? t(chipNote.key, { name: chipNote.name }) : "";
  const accessibleName = [label, valueText, leftText || noteText].filter(Boolean).join(" ");

  return (
    <button
      {...referenceProps}
      ref={chipRef}
      type="button"
      disabled={disabled}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={accessibleName}
      data-testid={ASSIGNEE_PANEL_TEST_ID.chip}
      className={PANEL_CHIP_CLASS}
    >
      <Icon aria-hidden="true" size={PANEL_ICON_SIZE} className={PANEL_CHIP_ICON_CLASS} />
      {showLabel && <span className={CHIP_KEY_CLASS}>{label}</span>}
      <span className={CHIP_VALUE_CLASS}>{valueText}</span>
      {leftText && (
        <span className={PANEL_LEFT_TAG_CLASS} data-testid={ASSIGNEE_PANEL_TEST_ID.colleagueLeft}>
          {leftText}
        </span>
      )}
      {noteText && (
        <span className={PANEL_LEFT_TAG_CLASS} data-testid={ASSIGNEE_PANEL_TEST_ID.chipNote}>
          {noteText}
        </span>
      )}
      <ChevronDown aria-hidden="true" size={PANEL_CARET_SIZE} className={CHIP_KEY_CLASS} />
    </button>
  );
}
