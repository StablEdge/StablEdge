/**
 * 派任务状态的判断（与宿主同一口径，`constants.test.ts` 对照）：
 * - 终态：宿主 `src-tauri/src/issues/colleague/constants.rs` 的 `status::TERMINAL`，之后不再有迁移；
 * - 在途：宿主 `src-tauri/src/issues/colleague/transitions.rs` 的 `in_flight`（`!is_terminal`），
 *   `assign::in_flight_task` 也用它判断改派 / 重复派出。
 */
import { COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

export const TERMINAL_STATUSES: readonly string[] = [
  COLLEAGUE_TASK_STATUS.declined,
  COLLEAGUE_TASK_STATUS.approved,
  COLLEAGUE_TASK_STATUS.cancelled,
  COLLEAGUE_TASK_STATUS.gone,
];

/** 派任务还在途（宿主 `transitions::in_flight`）。 */
export function isTaskInFlight(status: string): boolean {
  return !TERMINAL_STATUSES.includes(status);
}
