/**
 * 外部任务执行封顶（Q315）的前端常量：i18n key（`pages` 命名空间）、wire 值、测试 id。
 * 封顶由宿主推导（`issues::exec_cap`），前端只显示状态、在本人确认后调「放开」。
 */

/** 宿主 `IssueExecCapState.cap` 的取值（与 `issues::exec_cap::CAP_*` 同值）。 */
export const EXEC_CAP_NO_EXEC = "no_exec";
export const EXEC_CAP_LOCAL_EDIT = "local_edit";

/** 宿主 `ExecChoice` 的取值：允许 / 不允许运行命令和联网（宿主方案 v2）。 */
export const EXEC_CHOICE = { allow: "allow", deny: "deny" } as const;

/** 宿主 `ExecDefaultReason` 的取值：手动值为空时，默认值为什么是允许或不允许。 */
export const EXEC_DEFAULT_REASON = {
  verticalSuperior: "vertical_superior",
  allowlisted: "allowlisted",
  notAllowlisted: "not_allowlisted",
  /** 还在白名单里但已到期；本人移出的按 `notAllowlisted`。 */
  allowlistLapsed: "allowlist_lapsed",
  externalSource: "external_source",
  /** 上级关系没拉到或快照已过期：宿主按不允许处理，重查一次会再向后端拉。 */
  relationUnknown: "relation_unknown",
} as const;

export const EXEC_CAP_KEY = {
  /** 接入卡片复选框文字。 */
  allowExec: "issues.intake.execCap.allowExec",
  /** 复选框与放开确认里的风险提示（逐字，见 Q315 需求）。 */
  risk: "issues.intake.execCap.risk",
} as const;

export const EXEC_CAP_TEST_ID = {
  allowExec: "intake-allow-exec",
  row: "issue-exec-cap",
  release: "issue-exec-cap-release",
} as const;
