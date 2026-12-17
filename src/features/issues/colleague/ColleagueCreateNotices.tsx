/**
 * 新建任务弹窗里与「派给同事」有关的三块提示（F13②④，Q175-D6），从 `IssueCreateDialog` 拆出：
 * - 派出失败：任务已建好、仍在自己名下，给提示（Q266）与「打开那个任务」。可重试的错误给「重试」；
 *   对方离职 / 不在本企业（重试也没用）改给「转给其他同事」（Q276），点开同事选择、不含刚失败的那位；
 * - 选了同事：灰字说明同事那边怎么处理；
 * - 外发链接不合规（含超过条数上限）：拦下提交并提示，不截断。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { AssigneePanel } from "../assignee/AssigneePanel";
import type { PickerGroupKey } from "../assignee/constants";
import type { AssigneeValue, ColleaguePick } from "../assigneeValue";
import { ISSUE_I18N_NS } from "../constants";
import { TASK_LINKS_MAX, type TaskLinkError } from "../links/constants";
import {
  DISPATCH_OTHER_COLLEAGUE_KEY,
  DISPATCH_RETRY_LABEL_KEY,
  OTHER_COLLEAGUE_TEST_ID,
} from "./constants";
import { dispatchErrorKey, needsOtherColleague } from "./dispatchError";

const COLLEAGUE_NOTE_CLASS = "text-caption text-fg-subtle";
const LINK_ERROR_CLASS = "text-caption text-danger";
const OPEN_KEPT_BUTTON_CLASS = `ml-2 ${SETTINGS_INLINE_ACTION_BUTTON_CLASS}`;
const COLLEAGUE_ONLY: readonly PickerGroupKey[] = ["colleague"];

/** 已建好但没派出去的任务；重试按当时选的同事与截止再派。 */
export interface KeptIssue {
  id: string;
  error: unknown;
  colleague: ColleaguePick;
  dueAt: number | null;
}

export interface ColleagueCreateNoticesProps {
  kept: KeptIssue | null;
  /** 当前选的负责人是同事。 */
  toColleague: boolean;
  linkError: TaskLinkError | null;
  onOpenKept: (id: string) => void;
  /** 对已建好的那个任务再派一次。 */
  onRetryKept: () => void;
  /** 把已建好的那个任务改派给另一位同事（Q276）。 */
  onReassignKept: (colleague: ColleaguePick) => void;
  /** 重试进行中，按钮置灰。 */
  retrying: boolean;
}

const PICK_START: AssigneeValue = {
  assignee: "self",
  assigneeThread: "",
  reviewer: "human",
  reviewerThread: "",
};

function OtherColleaguePicker({
  kept,
  disabled,
  onPick,
}: {
  kept: KeptIssue;
  disabled: boolean;
  onPick: (colleague: ColleaguePick) => void;
}) {
  return (
    <span className="ml-2 inline-flex" data-testid={OTHER_COLLEAGUE_TEST_ID}>
      <AssigneePanel
        value={PICK_START}
        groups={COLLEAGUE_ONLY}
        disabled={disabled}
        excludeColleagueUuids={[kept.colleague.userUuid]}
        onConfirm={(next) => {
          if (next.colleague) onPick(next.colleague);
        }}
      />
    </span>
  );
}

export function ColleagueCreateNotices({
  kept,
  toColleague,
  linkError,
  onOpenKept,
  onRetryKept,
  onReassignKept,
  retrying,
}: ColleagueCreateNoticesProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [picking, setPicking] = useState(false);
  const otherColleague = kept !== null && needsOtherColleague(kept.error);
  return (
    <>
      {kept && (
        <InlineAlert tone="danger" role="alert" data-testid="issue-create-dispatch-failed">
          {t(dispatchErrorKey(kept.error))}
          {otherColleague ? (
            <button
              type="button"
              disabled={retrying}
              onClick={() => setPicking(true)}
              className={OPEN_KEPT_BUTTON_CLASS}
            >
              {t(DISPATCH_OTHER_COLLEAGUE_KEY)}
            </button>
          ) : (
            <button
              type="button"
              disabled={retrying}
              onClick={onRetryKept}
              className={OPEN_KEPT_BUTTON_CLASS}
            >
              {t(DISPATCH_RETRY_LABEL_KEY)}
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenKept(kept.id)}
            className={OPEN_KEPT_BUTTON_CLASS}
          >
            {t("issues.create.openExisting")}
          </button>
          {otherColleague && picking ? (
            <OtherColleaguePicker
              kept={kept}
              disabled={retrying}
              onPick={(colleague) => {
                setPicking(false);
                onReassignKept(colleague);
              }}
            />
          ) : null}
        </InlineAlert>
      )}
      {toColleague && (
        <p className={COLLEAGUE_NOTE_CLASS} data-testid="issue-create-colleague-note">
          {t("issues.create.colleagueNote")}
        </p>
      )}
      {linkError && (
        <p className={LINK_ERROR_CLASS} role="alert" data-testid="issue-create-link-error">
          {t(`issues.create.linkError.${linkError}`, { max: TASK_LINKS_MAX })}
        </p>
      )}
    </>
  );
}
