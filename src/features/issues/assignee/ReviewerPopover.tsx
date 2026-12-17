/**
 * 验收人 chip（人工验收 / 另一个 Agent 验收）。原来与负责人 chip 同在 `AssigneePopover` 里，负责人
 * 换成负责人面板后单独拿出来，形态不变。选了同事时验收人固定是本人（同事做完交回你验收），不出这个 chip。
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../../stores/chatStore";
import type { AssigneeValue } from "../assigneeValue";
import { ISSUE_I18N_NS } from "../constants";
import { PICKER_OPTION_ID } from "./constants";
import { OptionPopover } from "./OptionPopover";
import {
  applyReviewerOption,
  reviewerOptionId,
  threadOptions,
  type PickerGroup,
  type PickerOption,
} from "./pickerOptions";

export interface ReviewerPopoverProps {
  value: AssigneeValue;
  onChange: (next: AssigneeValue) => void;
  /** 不出现在对话列表里的对话（如任务的来源对话）。 */
  excludeThreadIds?: readonly string[];
  disabled?: boolean;
}

const NO_EXCLUDED: readonly string[] = [];
const REVIEWER_CHIP_TEST_ID = "reviewer-chip";

export function ReviewerPopover({
  value,
  onChange,
  excludeThreadIds = NO_EXCLUDED,
  disabled = false,
}: ReviewerPopoverProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const threads = useChatStore((state) => state.threads);
  const existingHint = t("issues.assigneePop.existingHint");

  const groups = useMemo<PickerGroup[]>(
    () => [
      { key: "self", title: t("issues.assigneePop.group.self") },
      { key: "agent", title: t("issues.assigneePop.group.reviewAgent") },
    ],
    [t],
  );
  const options = useMemo<PickerOption[]>(() => {
    // 验收对话不能是负责的那条对话。
    const exclude =
      value.assignee === "existingThread" && value.assigneeThread
        ? [...excludeThreadIds, value.assigneeThread]
        : excludeThreadIds;
    return [
      { id: PICKER_OPTION_ID.human, group: "self", label: t("issues.reviewer.human") },
      ...threadOptions(threads, existingHint, exclude),
    ];
  }, [threads, existingHint, excludeThreadIds, value.assignee, value.assigneeThread, t]);

  if (value.colleague) return null;
  const selectedId = reviewerOptionId(value);
  const valueText =
    options.find((option) => option.id === selectedId)?.label ?? t("issues.create.pickThread");

  return (
    <OptionPopover
      label={t("issues.assigneePop.reviewer")}
      valueText={valueText}
      groups={groups}
      options={options}
      selectedId={selectedId}
      onSelect={(id) => onChange(applyReviewerOption(value, id))}
      searchPlaceholder={t("issues.assigneePop.search")}
      noMatchText={t("issues.assigneePop.noMatch")}
      disabled={disabled}
      testId={REVIEWER_CHIP_TEST_ID}
    />
  );
}
