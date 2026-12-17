/**
 * 任务详情右栏底部的操作区（详情稿 v13）：只列当前状态能做的操作；停止、结束任务靠左，其余靠右，
 * 主操作在最右。要填内容的操作（打回、停止、交回、回复、恢复、结束任务）点了在原位展开输入框，
 * 确认时才发；打回、回复、交回必填。没有可做的操作、也没有失败提示时整块不显示。
 *
 * 同事派来的任务这里还有本机的「开始做 / 撤回开始」；我派给同事的任务另起一行放派出方的按钮。
 */
import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { IssueDetail } from "../../../generated/commands";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { AssignerTaskActions } from "../colleague/AssignerTaskActions";
import { isLocalOpen, receivedStartAction } from "../colleague/inProgress";
import { colleagueInfoOf, isAssignedToMe } from "../colleague/kindGuards";
import { RecallButton } from "../colleague/RecallButton";
import { StartToggle } from "../colleague/StartToggle";
import { TaskActionError } from "../colleague/TaskStatusParts";
import { CLOSE_OUTCOMES, ISSUE_I18N_NS } from "../constants";
import { isOutcome } from "../historyText";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { useIssuesStore } from "../issuesStore";
import { DETAIL_ACTION, showsAssignerRow, type DetailActionSpec } from "./detailActionLogic";
import {
  DETAIL_ACTION_BUTTON_CLASS,
  DETAIL_ACTION_ROW_CLASS,
  DETAIL_ACTIONS_CLASS,
  DETAIL_FORM_LABEL_CLASS,
  DETAIL_FORM_ROWS,
  DETAIL_FORM_SELECT_CLASS,
  DETAIL_KEY,
  DETAIL_TEST_ID,
} from "./detailConstants";
import type { DetailActions } from "./useDetailActions";

function refreshIssues(): void {
  void useIssuesStore.getState().refresh();
}

/** 展开的输入框：标签、（结束任务时）结束方式、内容、取消 / 确认。 */
function ActionForm({ spec, actions }: { spec: DetailActionSpec; actions: DetailActions }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const inputId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  const form = spec.form;
  if (!form) return null;
  const missing = form.required && !actions.text.trim();
  return (
    <div className="space-y-2" data-testid={DETAIL_TEST_ID.form} data-action={spec.action}>
      <label htmlFor={inputId} className={DETAIL_FORM_LABEL_CLASS}>
        {t(form.labelKey)}
      </label>
      {form.outcome && (
        <select
          className={DETAIL_FORM_SELECT_CLASS}
          value={actions.outcome}
          aria-label={t(DETAIL_KEY.outcome)}
          disabled={actions.busy}
          onChange={(event) => {
            if (isOutcome(event.target.value)) actions.setOutcome(event.target.value);
          }}
        >
          {CLOSE_OUTCOMES.map((value) => (
            <option key={value} value={value}>
              {t(`issues.outcome.${value}`)}
            </option>
          ))}
        </select>
      )}
      <textarea
        ref={inputRef}
        id={inputId}
        data-testid={DETAIL_TEST_ID.formInput}
        className={FIELD_TEXT_INPUT_CLASS}
        rows={DETAIL_FORM_ROWS}
        maxLength={form.maxChars}
        value={actions.text}
        placeholder={t(form.required ? DETAIL_KEY.formRequired : DETAIL_KEY.formOptional)}
        disabled={actions.busy}
        onChange={(event) => actions.setText(event.target.value)}
      />
      <div className={DETAIL_ACTION_ROW_CLASS}>
        <span className="flex-1" />
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.GHOST}
          className={DETAIL_ACTION_BUTTON_CLASS}
          disabled={actions.busy}
          onClick={actions.cancel}
        >
          {t(DETAIL_KEY.cancel)}
        </ActionButton>
        <ActionButton
          variant={
            spec.action === DETAIL_ACTION.stop
              ? ACTION_BUTTON_VARIANT.DANGER
              : ACTION_BUTTON_VARIANT.PRIMARY
          }
          className={DETAIL_ACTION_BUTTON_CLASS}
          disabled={actions.busy || missing}
          onClick={actions.confirm}
        >
          {t(spec.labelKey)}
        </ActionButton>
      </div>
    </div>
  );
}

export interface DetailActionBarProps {
  detail: IssueDetail;
  actions: DetailActions;
}

export function DetailActionBar({ detail, actions }: DetailActionBarProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const { issue } = detail;
  const info = colleagueInfoOf(issue);
  const assignerRow = showsAssignerRow(issue);
  const failed = actions.error !== null || actions.colleague.error !== null;
  if (actions.specs.length === 0 && !assignerRow && !failed) return null;
  // 同事派来的任务：还没开始时「开始做」是主操作，排最右；开始后「撤回开始」排在交回前面。
  const startToggle =
    info && isAssignedToMe(issue) ? (
      <StartToggle
        status={info.status}
        startedAt={info.startedAt}
        localOpen={isLocalOpen(issue)}
        action={actions.colleague}
        className={DETAIL_ACTION_BUTTON_CLASS}
      />
    ) : null;
  const startLast = receivedStartAction(issue) === "start";

  const button = (spec: DetailActionSpec) => (
    <ActionButton
      key={spec.action}
      variant={spec.variant}
      className={DETAIL_ACTION_BUTTON_CLASS}
      data-detail-action={spec.action}
      disabled={actions.busy}
      onClick={() => actions.trigger(spec)}
    >
      {t(spec.labelKey)}
    </ActionButton>
  );

  return (
    <div className={DETAIL_ACTIONS_CLASS} data-testid={DETAIL_TEST_ID.actions}>
      {actions.error !== null && (
        <InlineAlert tone="danger" role="alert">
          {t(issueErrorKey(actions.error), { detail: issueErrorDetail(actions.error) })}
        </InlineAlert>
      )}
      <TaskActionError error={actions.colleague.error} />
      {actions.open ? (
        <ActionForm spec={actions.open} actions={actions} />
      ) : (
        <>
          {assignerRow && info && (
            <div className={DETAIL_ACTION_ROW_CLASS}>
              <AssignerTaskActions
                shareUuid={info.shareUuid}
                status={info.status}
                onChanged={refreshIssues}
              />
              <RecallButton issue={issue} />
            </div>
          )}
          {actions.specs.length > 0 && (
            <div className={DETAIL_ACTION_ROW_CLASS}>
              {actions.specs.filter((spec) => spec.lead).map(button)}
              <span className="flex-1" />
              {!startLast && startToggle}
              {actions.specs.filter((spec) => !spec.lead).map(button)}
              {startLast && startToggle}
            </div>
          )}
        </>
      )}
    </div>
  );
}
