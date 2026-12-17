/**
 * 同事接手（Q175-D6）的前端常量。与宿主 `src-tauri/src/issues/colleague/constants.rs` 抄同一组值，
 * `constants.test.ts` 读 Rust 文本对照，改一边忘了另一边会挂测试。
 *
 * 总开关沿用 `assignee/constants.ts` 的 `COLLEAGUE_ASSIGN_ENABLED`（弹出层「同事」分组），
 * 测试同样对照宿主 `COLLEAGUE_TASK_ENABLED`，不另起一个开关。
 */

/** 负责人种类与关联种类里 D6 新增的值（generated 重新生成前前端还没有这两个字面量）。 */
export const COLLEAGUE_ASSIGNEE_KIND = "colleague" as const;
export const URL_LINK_KIND = "url" as const;

/**
 * 新建任务 / 行内改负责人时选中的负责人种类（F13②）：自己 / 我的 Agent / 同事。
 * 同事先按自己建好，再经 `issue_reassign(kind=colleague)` 派出。
 */
export const PICKED_ASSIGNEE_KIND = {
  self: "self",
  agent: "agent",
  colleague: COLLEAGUE_ASSIGNEE_KIND,
} as const;
export type PickedAssigneeKind = (typeof PICKED_ASSIGNEE_KIND)[keyof typeof PICKED_ASSIGNEE_KIND];

/**
 * 宿主 `SHARE_TASK_*` 码的文案前缀（pages 命名空间），留给接收、催办等派任务动作用。
 * 派出失败不按码出文案，见 {@link DISPATCH_FAILED_I18N_KEY}。
 */
export const COLLEAGUE_ERROR_I18N_PREFIX = "issues.colleague.error";
/** 派任务场景里「对方已撤回这条任务」（Q272⑥），消息卡与动作报错共用。 */
export const TASK_REVOKED_I18N_KEY = `${COLLEAGUE_ERROR_I18N_PREFIX}.SHARE_REVOKED`;

/**
 * 派给同事失败的提示（Q266）：默认统一一句「请点重试」；对方离职 / 停用、不在本企业这两类重试也没用，
 * 单独给原因（key 拆开，方便单独改文案）。
 */
export const DISPATCH_FAILED_I18N_KEY = {
  retry: "issues.colleague.dispatchFailed.retry",
  /** 列表行内改派失败的默认一档（行内没有重试按钮，重新选一次同事就是重试，Q270）。 */
  reselect: "issues.colleague.dispatchFailed.reselect",
  recipientInactive: "issues.colleague.dispatchFailed.recipientInactive",
  recipientUnavailable: "issues.colleague.dispatchFailed.recipientUnavailable",
  /** 已有在途派任务（`ISSUE_COLLEAGUE_IN_FLIGHT` 带 share_uuid）：要改派先撤回。 */
  alreadyAssigned: "issues.colleague.dispatchFailed.alreadyAssigned",
} as const;
/** 新建弹窗里派出失败后的「重试」按钮文案（复用现有 key）。 */
export const DISPATCH_RETRY_LABEL_KEY = "issues.quick.retry";
/** 对方离职 / 不在本企业时的「转给其他同事」（Q276）。 */
export const DISPATCH_OTHER_COLLEAGUE_KEY = "issues.colleague.dispatchFailed.otherColleague";
export const OTHER_COLLEAGUE_TEST_ID = "issue-create-other-colleague";
/** 派出失败写日志的前缀；原因里的派发编号等 id 换成下面的占位符。 */
export const DISPATCH_FAILED_LOG_MESSAGE = "[issues] colleague dispatch failed";
export const DISPATCH_LOG_ID_PLACEHOLDER = "[ID]";

/** 本机在一条派任务里的角色（宿主 `ROLE_ASSIGNER` / `ROLE_ASSIGNEE`）。接收方不能再转派。 */
export const COLLEAGUE_ROLE = { assigner: "assigner", assignee: "assignee" } as const;

/**
 * 负责人弹出层「同事」组输入关键词后，停顿这么久（毫秒）再走后端 `/colleagues?keyword=` 搜索；
 * 没输入关键词时只显示目录第一页。
 */
export const COLLEAGUE_SEARCH_DEBOUNCE_MS = 300;

/** 一次派出最多带多少条链接；超过整体拒绝，不截断。 */
export const TASK_LINKS_MAX = 20;
/** `url` 种类关联的值上限（字符）。 */
export const URL_LINK_VALUE_MAX_CHARS = 2_048;
/** 只外发 https 链接。 */
export const URL_LINK_SCHEME = "https://";

/**
 * 前端触发 `issue_colleague_task_sync` 的节流间隔（毫秒）：同一范围（某个 share / 全部在途）
 * 在这段时间内只拉一次。sync 拉到变化后宿主会广播 `ISSUE_CHANGED`，节流也挡住由此回环的再拉取。
 */
export const COLLEAGUE_SYNC_THROTTLE_MS = 30_000;
/** 节流表里「全部在途」那一档的键（`shareUuid` 为 null 时）。 */
export const COLLEAGUE_SYNC_ALL_KEY = "*";

/** 派任务动作（与宿主 `colleague::actions::TaskAction` 的 snake_case 一致）。 */
export const COLLEAGUE_TASK_ACTIONS = [
  "accept",
  "decline",
  "submit",
  "approve",
  "return",
  "cancel",
  "nudge",
  "repair",
  "lookup",
  "start",
  "unstart",
  "recall",
] as const;
export type ColleagueTaskAction = (typeof COLLEAGUE_TASK_ACTIONS)[number];
