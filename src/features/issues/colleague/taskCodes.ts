/**
 * 派任务（Q175-D6）的 UB 业务码与码名。契约里写作 `TASK_*`，宿主码名沿用 shares 的 `SHARE_` 前缀
 * （`src-tauri/src/collab/share/codes.rs`）。`colleague-share/errors.ts` 已到行数上限、不再加长，
 * 这几条先登记在这里；接收 UI 做的时候再并入 shares 错误归一。
 */
export const SHARE_TASK_BIZ_CODE = {
  TASK_FORWARD_FORBIDDEN: 5637,
  TASK_STATE_INVALID: 5638,
  TASK_ACTOR_FORBIDDEN: 5639,
  TASK_NUDGE_TOO_SOON: 5642,
} as const;

export const SHARE_TASK_CODE_NAME = {
  TASK_FORWARD_FORBIDDEN: "SHARE_TASK_FORWARD_FORBIDDEN",
  TASK_STATE_INVALID: "SHARE_TASK_STATE_INVALID",
  TASK_ACTOR_FORBIDDEN: "SHARE_TASK_ACTOR_FORBIDDEN",
  TASK_NUDGE_TOO_SOON: "SHARE_TASK_NUDGE_TOO_SOON",
  /** 宿主侧：UB 没回显 `task`（老版本），已撤回这条转发。 */
  TASK_UNSUPPORTED: "SHARE_TASK_UNSUPPORTED",
} as const;

export type ShareTaskCodeName = (typeof SHARE_TASK_CODE_NAME)[keyof typeof SHARE_TASK_CODE_NAME];
