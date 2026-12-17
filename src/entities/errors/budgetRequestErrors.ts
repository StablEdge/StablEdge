/**
 * UB orchestration 额度申请业务码（经 DAB 原样透传；数字码在 `parseDetail` 里已转成字符串）。
 * 与 DAB wire code 分开登记：`dabErrorCatalog.ts` 只放 DAB 自己的码（check-dab-errors 按它计数）。
 */
import type { DabErrorDetail } from "./dabError";
import type { DabErrorDefinition } from "./errorPolicyTypes";

export const UB_ORCHESTRATION_ERROR_CODE = {
  /**
   * 非法请求（业务校验失败）。旧版 UB 的「已有进行中的申请」也用这个码，靠 message 区分；
   * 撤销 / 重提时表示记录不在退回状态或已经结束（DAB 3ee6807）。
   */
  INVALID_REQUEST: "6106",
  /** 不是本人的申请。 */
  NOT_OWNER: "6107",
  /** 超出部门总额。 */
  DEPARTMENT_TOTAL_EXCEEDED: "6108",
  /** 没有审批人。 */
  NO_APPROVER: "6109",
  /** 已有进行中 / 已退回的申请（0044 新码，`data.details` 带申请摘要）。 */
  REQUEST_IN_PROGRESS: "6111",
} as const;

export type UbOrchestrationErrorCode =
  (typeof UB_ORCHESTRATION_ERROR_CODE)[keyof typeof UB_ORCHESTRATION_ERROR_CODE];

/** 旧版 UB 重复提交时的 message（`ExtensionRequestAlreadyRunning`），只在 6106 下用于兼容判断。 */
export const LEGACY_REQUEST_RUNNING_MESSAGE = "extension request already running";

/** 只影响这次申请，不阻塞推理、不暂停对话队列。 */
export const UB_ORCHESTRATION_ERROR_CATALOG = {
  [UB_ORCHESTRATION_ERROR_CODE.INVALID_REQUEST]: {
    textKey: "errors.codes.budgetRequestInvalid",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: false,
  },
  [UB_ORCHESTRATION_ERROR_CODE.NOT_OWNER]: {
    textKey: "errors.codes.budgetRequestNotOwner",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: false,
  },
  [UB_ORCHESTRATION_ERROR_CODE.DEPARTMENT_TOTAL_EXCEEDED]: {
    textKey: "errors.codes.budgetDepartmentTotalExceeded",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: false,
  },
  [UB_ORCHESTRATION_ERROR_CODE.NO_APPROVER]: {
    textKey: "errors.codes.budgetNoApprover",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: false,
  },
  [UB_ORCHESTRATION_ERROR_CODE.REQUEST_IN_PROGRESS]: {
    textKey: "errors.codes.budgetRequestInProgress",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: false,
  },
} as const satisfies Record<UbOrchestrationErrorCode, DabErrorDefinition>;

export function isKnownUbOrchestrationErrorCode(code: string): code is UbOrchestrationErrorCode {
  return (Object.values(UB_ORCHESTRATION_ERROR_CODE) as string[]).includes(code);
}

/**
 * 提交被「已有申请」挡回：6111 一律算；6106 只有带明细或 message 是旧版重复申请文案时才算
 * （6106 也是 UB 的通用校验失败码，金额 / 理由不合法时不能误报成「已有申请」）。
 */
export function isBudgetRequestConflict(
  detail: Pick<DabErrorDetail, "code" | "message" | "requestConflict">,
): boolean {
  if (detail.code === UB_ORCHESTRATION_ERROR_CODE.REQUEST_IN_PROGRESS) return true;
  if (detail.code !== UB_ORCHESTRATION_ERROR_CODE.INVALID_REQUEST) return false;
  if (detail.requestConflict) return true;
  return detail.message.toLowerCase().includes(LEGACY_REQUEST_RUNNING_MESSAGE);
}
