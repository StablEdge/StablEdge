/** 派任务动作共用的小件：UB 状态标签、失败提示（按错误码给人话）、对方那边已不存在的提示。 */
import { useTranslation } from "react-i18next";
import { StatusTag, type StatusTagTone } from "../../../shared/ui/StatusTag";
import { ISSUE_I18N_NS } from "../constants";
import { cancelReasonKey } from "./cancelReason";
import { COLLEAGUE_ROLE } from "./constants";
import { colleagueDisplayStatus } from "./inProgress";
import { colleagueStatusLabelKey, type ColleagueRole } from "./statusLabels";
import type { TaskActionErrorText } from "./taskActionError";
import {
  ASSIGNEE_KEY,
  ASSIGNEE_TEST_ID,
  COLLEAGUE_IN_PROGRESS,
  COLLEAGUE_TASK_STATUS,
  IN_PROGRESS_TONE,
  STATUS_TONE,
  type ColleagueTaskStatus,
} from "./taskActionConstants";

const UNKNOWN_TONE: StatusTagTone = "off";

function isKnownStatus(status: string): status is ColleagueTaskStatus {
  return Object.prototype.hasOwnProperty.call(STATUS_TONE, status);
}

export interface ColleagueTaskStatusTagProps {
  status: string;
  /** 接收方本机「开始做」的时间；有值且状态可开始时显示「处理中」（Q272③a）。 */
  startedAt?: number | null;
  /** 本机任务还开着；关掉了就不显示「处理中」。不传按开着（没有本机任务时 startedAt 也为空）。 */
  localOpen?: boolean;
  /** 本机在这条派任务里的角色；不传按接收方（已交回显示「待对方验收」）。 */
  role?: ColleagueRole;
}

export function ColleagueTaskStatusTag({
  status,
  startedAt,
  localOpen = true,
  role = COLLEAGUE_ROLE.assignee,
}: ColleagueTaskStatusTagProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const shown = colleagueDisplayStatus(status, startedAt, localOpen);
  let tone: StatusTagTone = UNKNOWN_TONE;
  if (shown === COLLEAGUE_IN_PROGRESS) tone = IN_PROGRESS_TONE;
  else if (isKnownStatus(status)) tone = STATUS_TONE[status];
  return (
    <span data-testid={ASSIGNEE_TEST_ID.status} data-status={shown}>
      <StatusTag tone={tone}>{t(colleagueStatusLabelKey(shown, role))}</StatusTag>
    </span>
  );
}

/** 「这条任务在对方那边已不存在」（本机状态 gone，Q278）；不是 gone 时不画。 */
export function TaskGoneNotice({ status }: { status: string | null | undefined }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (status !== COLLEAGUE_TASK_STATUS.gone) return null;
  return (
    <p data-testid={ASSIGNEE_TEST_ID.gone} className="text-caption text-fg-muted">
      {t(ASSIGNEE_KEY.gone)}
    </p>
  );
}

/** 系统收回的原因（按 UB `reason_code` 出文案）；null 或不认识的码不画。 */
export function TaskCancelReason({ reasonCode }: { reasonCode: string | null | undefined }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const key = cancelReasonKey(reasonCode);
  if (!key) return null;
  return (
    <p data-testid={ASSIGNEE_TEST_ID.cancelReason} className="text-caption text-fg-muted">
      {t(key)}
    </p>
  );
}

export function TaskActionError({ error }: { error: TaskActionErrorText | null }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (!error) return null;
  return (
    <p
      role="alert"
      data-testid={ASSIGNEE_TEST_ID.error}
      data-error-key={error.key}
      className="w-full break-words text-caption text-danger"
    >
      {t(error.key, { detail: error.detail })}
    </p>
  );
}
