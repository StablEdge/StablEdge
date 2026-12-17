/**
 * 派任务被系统收回的原因码（UB `task.reason_code`）→ i18n 文案键。系统收回时 `reason` 正文为空，
 * 只能按码出文案；用户自己取消时码为 null。值与宿主 `REASON_CODE_*`
 * （`src-tauri/src/issues/colleague/constants.rs`）一致，`constants.test.ts` 对照。
 */

export const TASK_REASON_CODE = {
  memberLeft: "member_left",
  assignerLeft: "assigner_left",
} as const;
export type TaskReasonCode = (typeof TASK_REASON_CODE)[keyof typeof TASK_REASON_CODE];

const PREFIX = "issues.colleague.cancelReason";
export const CANCEL_REASON_KEY: Readonly<Record<TaskReasonCode, string>> = {
  [TASK_REASON_CODE.memberLeft]: `${PREFIX}.memberLeft`,
  [TASK_REASON_CODE.assignerLeft]: `${PREFIX}.assignerLeft`,
};

/** 宿主「远端状态变化」历史的种类（`history_kind::STATUS`）；只在这类正文里换原因码。 */
export const HISTORY_KIND_STATUS = "status";
/** 宿主派任务状态历史正文里各段的分隔（`remote::history_text` 的 `：`）。 */
export const COLLEAGUE_HISTORY_SEPARATOR = "：";

function isTaskReasonCode(code: string): code is TaskReasonCode {
  return Object.prototype.hasOwnProperty.call(CANCEL_REASON_KEY, code);
}

/** 原因码对应的文案键；null、空串与不认识的码一律 null（不显示）。 */
export function cancelReasonKey(code: string | null | undefined): string | null {
  return code && isTaskReasonCode(code) ? CANCEL_REASON_KEY[code] : null;
}

/**
 * 历史正文里把已知原因码段换成文案；其他段（含不认识的码）原样保留。只处理 `status` 种类，
 * 其余种类的正文（备注等用户文字）不动。
 */
export function localizeReasonCodes(
  kind: string,
  text: string,
  t: (key: string) => string,
): string {
  if (kind !== HISTORY_KIND_STATUS || !text) return text;
  return text
    .split(COLLEAGUE_HISTORY_SEPARATOR)
    .map((part) => {
      const key = cancelReasonKey(part.trim());
      return key ? t(key) : part;
    })
    .join(COLLEAGUE_HISTORY_SEPARATOR);
}
