/**
 * 待办任务宿主事件。
 *
 * 与 `authEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。
 * 事件名的值仍来自 `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type {
  IssueChangedPayload,
  IssueDeliveryChangedPayload,
  IssueExtDecisionChangedPayload,
  IssueIntakeChangedPayload,
  IssueSyncChangedPayload,
} from "../generated/commands";

export const ISSUE_HOST_EVENT = {
  /** 任务有增改或派生状态变了，详见 `docs/events.md` §2.38。 */
  ISSUE_CHANGED: HOST_EVENT.ISSUE_CHANGED,
  /** 某条对话有了待投递的任务消息（或认领被释放），详见 §2.39。 */
  ISSUE_DELIVERY_CHANGED: HOST_EVENT.ISSUE_DELIVERY_CHANGED,
  /** 任务双向同步的状态变了（出站、拉取、冲突提示），详见 §2.43。 */
  ISSUE_SYNC_CHANGED: HOST_EVENT.ISSUE_SYNC_CHANGED,
  /** 待接入（外部任务准入）有变化，详见 §2.44。 */
  ISSUE_INTAKE_CHANGED: HOST_EVENT.ISSUE_INTAKE_CHANGED,
  /** 一次外部审批决定有了结果（succeeded / already_handled / failed；执行中不发）。 */
  ISSUE_EXT_DECISION_CHANGED: HOST_EVENT.ISSUE_EXT_DECISION_CHANGED,
} as const;

/** `ISSUE_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface IssueHostEventPayloadMap {
  [ISSUE_HOST_EVENT.ISSUE_CHANGED]: IssueChangedPayload;
  [ISSUE_HOST_EVENT.ISSUE_DELIVERY_CHANGED]: IssueDeliveryChangedPayload;
  [ISSUE_HOST_EVENT.ISSUE_SYNC_CHANGED]: IssueSyncChangedPayload;
  [ISSUE_HOST_EVENT.ISSUE_INTAKE_CHANGED]: IssueIntakeChangedPayload;
  [ISSUE_HOST_EVENT.ISSUE_EXT_DECISION_CHANGED]: IssueExtDecisionChangedPayload;
}
